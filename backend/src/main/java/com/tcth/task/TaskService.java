package com.tcth.task;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.tcth.common.BizException;
import com.tcth.common.ErrorCode;
import com.tcth.common.OpContext;
import com.tcth.user.SysUser;
import com.tcth.user.SysUserMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.LocalDate;
import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.stream.Collectors;
import java.util.stream.Stream;

/**
 * 任务域服务层：权限矩阵、状态机、审计、幂等的统一入口（设计文档 3.2-3.5）。
 * 权限校验只写在 Service，不写在 Controller；DataScope 在 Mapper 层强制拼。
 */
@Slf4j
@Service
public class TaskService {

    private static final long IDEM_TTL_MINUTES = 10;
    /** idem_record.idem_key 列宽（VARCHAR(80)），派生键连同用户前缀必须落在列内。 */
    private static final int IDEM_KEY_MAX_LEN = 80;
    /** 分页上限：既防深翻页拖库，也保证 (page-1)*size 不溢出。 */
    private static final int MAX_PAGE = 100_000;
    private static final Set<String> PRIORITIES = Set.of("HIGH", "MEDIUM", "LOW");

    private final TaskMapper taskMapper;
    private final TaskEventMapper eventMapper;
    private final IdemRecordMapper idemMapper;
    private final SysUserMapper userMapper;
    private final ObjectMapper om;
    private final boolean allowPastDueDate;

    public TaskService(TaskMapper taskMapper, TaskEventMapper eventMapper,
                       IdemRecordMapper idemMapper, SysUserMapper userMapper, ObjectMapper om,
                       @Value("${tcth.task.allow-past-due-date:true}") boolean allowPastDueDate) {
        this.taskMapper = taskMapper;
        this.eventMapper = eventMapper;
        this.idemMapper = idemMapper;
        this.userMapper = userMapper;
        this.om = om;
        this.allowPastDueDate = allowPastDueDate;
    }

    // ---------- 查询 ----------

    public Map<String, Object> list(TaskQuery q, OpContext ctx) {
        int page = q.getPage() == null ? 1 : Math.max(1, Math.min(MAX_PAGE, q.getPage()));
        int size = q.getSize() == null ? 10 : Math.min(100, Math.max(1, q.getSize()));
        long offset = (long) (page - 1) * size;
        String status = normalizeStatus(q.getStatus());
        String priority = normalizePriority(q.getPriority());
        String keyword = q.getKeyword() == null || q.getKeyword().isBlank() ? null : q.getKeyword().trim();
        long total = taskMapper.countScoped(ctx.getUserId(), ctx.isAdmin(), status, priority,
                q.getAssigneeId(), q.getDueBefore(), q.getDueAfter(), keyword);
        List<Task> rows = total == 0 ? List.of() : taskMapper.selectScoped(ctx.getUserId(), ctx.isAdmin(),
                status, priority, q.getAssigneeId(), q.getDueBefore(), q.getDueAfter(), keyword,
                offset, size);
        Map<Long, String> names = displayNames(rows.stream()
                .flatMap(t -> Stream.of(t.getCreatorId(), t.getAssigneeId()))
                .filter(Objects::nonNull).collect(Collectors.toSet()));
        List<Map<String, Object>> list = new ArrayList<>();
        for (Task t : rows) list.add(withNames(t, names));
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("list", list);
        data.put("total", total);
        data.put("page", page);
        data.put("size", size);
        return data;
    }

    public Map<String, Object> detail(long id, OpContext ctx) {
        return withNames(mustGetVisible(id, ctx), null);
    }

    public Map<String, Object> transitions(long id, OpContext ctx) {
        Task t = mustGetVisible(id, ctx);
        TaskStatus cur = TaskStatus.valueOf(t.getStatus());
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("current", cur.name());
        data.put("allowed", cur.next().stream().map(Enum::name).toList());
        return data;
    }

    public List<Map<String, Object>> events(long id, OpContext ctx) {
        mustGetVisible(id, ctx);
        List<TaskEvent> evs = eventMapper.selectList(new LambdaQueryWrapper<TaskEvent>()
                .eq(TaskEvent::getTaskId, id).orderByAsc(TaskEvent::getId));
        Map<Long, String> names = displayNames(evs.stream().map(TaskEvent::getOperatorId)
                .filter(Objects::nonNull).collect(Collectors.toSet()));
        List<Map<String, Object>> out = new ArrayList<>();
        for (TaskEvent e : evs) {
            Map<String, Object> m = om.convertValue(e, new TypeReference<LinkedHashMap<String, Object>>() {});
            m.put("operatorName", names.get(e.getOperatorId()));
            out.add(m);
        }
        return out;
    }

    // ---------- 创建（含幂等） ----------

    @Transactional
    public Map<String, Object> create(TaskCreateRequest req, OpContext ctx, String idemKey) {
        String key = null;
        if (idemKey != null && !idemKey.isBlank()) {
            // 幂等键必须按「主体」隔离：客户端键只在本用户命名空间内有效，
            // 否则 B 用户复用 A 的键会回放 A 的响应（跨用户数据泄露）。
            String prefix = "u" + ctx.getUserId() + ":";
            String clientKey = idemKey.trim();
            int maxClient = IDEM_KEY_MAX_LEN - prefix.length();
            if (clientKey.length() > maxClient) {
                throw new BizException(ErrorCode.INVALID_ARG, "Idempotency-Key 最长 " + maxClient + " 字符");
            }
            key = prefix + clientKey;
            int inserted = idemMapper.insertIgnore(key, "task:create");
            if (inserted == 0) {
                IdemRecord rec = idemMapper.selectById(key);
                if (rec != null && "DONE".equals(rec.getStatus())) {
                    boolean expired = rec.getCreatedAt() != null
                            && rec.getCreatedAt().isBefore(LocalDateTime.now().minusMinutes(IDEM_TTL_MINUTES));
                    if (!expired) {
                        try {
                            Map<String, Object> cached = om.readValue(rec.getResponseJson(),
                                    new TypeReference<LinkedHashMap<String, Object>>() {});
                            cached.put("deduplicated", true);
                            return cached;
                        } catch (Exception e) {
                            throw new BizException(ErrorCode.INTERNAL, "幂等回放数据损坏");
                        }
                    }
                    // 超过 TTL：删旧记录重新执行；并发抢锁失败则按处理中返回
                    idemMapper.deleteById(key);
                    if (idemMapper.insertIgnore(key, "task:create") == 0) {
                        throw new BizException(ErrorCode.IDEM_IN_FLIGHT);
                    }
                } else {
                    throw new BizException(ErrorCode.IDEM_IN_FLIGHT);
                }
            }
        }

        String priority = req.getPriority() == null ? "MEDIUM" : req.getPriority();
        if (!PRIORITIES.contains(priority)) throw new BizException(ErrorCode.INVALID_ARG, "priority 必须是 HIGH/MEDIUM/LOW");
        checkDueDate(req.getDueDate());
        if (req.getAssigneeId() != null) mustActiveUser(req.getAssigneeId());

        Task t = new Task();
        t.setTitle(req.getTitle().trim());
        t.setDescription(req.getDescription());
        t.setPriority(priority);
        t.setStatus(TaskStatus.TODO.name());
        t.setAssigneeId(req.getAssigneeId());
        t.setCreatorId(ctx.getUserId());
        t.setDueDate(req.getDueDate());
        t.setVersion(0);
        taskMapper.insert(t);
        record(t.getId(), "CREATE", null, TaskStatus.TODO.name(), null, null, t.getTitle(), ctx);

        Map<String, Object> data = withNames(t, null);
        if (key != null) {
            try {
                idemMapper.markDone(key, om.writeValueAsString(data));
            } catch (Exception e) {
                throw new BizException(ErrorCode.INTERNAL, "幂等记录写入失败");
            }
        }
        return data;
    }

    // ---------- 编辑 / 指派 ----------

    @Transactional
    public Map<String, Object> update(long id, TaskUpdateRequest req, OpContext ctx) {
        Task t = mustGetVisible(id, ctx);
        mustManage(t, ctx);
        List<String[]> diffs = new ArrayList<>();
        if (req.getTitle() != null && !req.getTitle().isBlank() && !req.getTitle().trim().equals(t.getTitle())) {
            diffs.add(new String[]{"title", t.getTitle(), req.getTitle().trim()});
            t.setTitle(req.getTitle().trim());
        }
        String curDesc = t.getDescription() == null ? "" : t.getDescription();
        if (req.getDescription() != null && !req.getDescription().equals(curDesc)) {
            diffs.add(new String[]{"description", t.getDescription(), req.getDescription()});
            t.setDescription(req.getDescription().isEmpty() ? null : req.getDescription());
        }
        if (req.getPriority() != null && !req.getPriority().equals(t.getPriority())) {
            if (!PRIORITIES.contains(req.getPriority())) throw new BizException(ErrorCode.INVALID_ARG, "priority 必须是 HIGH/MEDIUM/LOW");
            diffs.add(new String[]{"priority", t.getPriority(), req.getPriority()});
            t.setPriority(req.getPriority());
        }
        boolean clearDueDate = Boolean.TRUE.equals(req.getClearDueDate());
        if (clearDueDate) {
            // 显式清空：null 表示「不修改」，因此清空需要独立开关（契约见 TaskUpdateRequest）。
            if (t.getDueDate() != null) {
                diffs.add(new String[]{"dueDate", t.getDueDate().toString(), null});
                t.setDueDate(null);
            }
        } else if (req.getDueDate() != null && !req.getDueDate().equals(t.getDueDate())) {
            checkDueDate(req.getDueDate());
            diffs.add(new String[]{"dueDate", String.valueOf(t.getDueDate()), req.getDueDate().toString()});
            t.setDueDate(req.getDueDate());
        }
        if (diffs.isEmpty()) return withNames(t, null);
        int rows = taskMapper.updateFields(id, t.getTitle(), t.getDescription(), t.getPriority(),
                t.getDueDate(), t.getAssigneeId(), t.getVersion());
        if (rows == 0) throw new BizException(ErrorCode.VERSION_CONFLICT);
        for (String[] d : diffs) record(id, "EDIT", null, null, d[0], d[1], d[2], ctx);
        return withNames(taskMapper.selectById(id), null);
    }

    @Transactional
    public Map<String, Object> assign(long id, Long assigneeId, OpContext ctx) {
        Task t = mustGetVisible(id, ctx);
        mustManage(t, ctx);
        if (assigneeId != null) mustActiveUser(assigneeId);
        if (Objects.equals(assigneeId, t.getAssigneeId())) return withNames(t, null);
        String oldName = displayName(t.getAssigneeId());
        String newName = displayName(assigneeId);
        int rows = taskMapper.updateFields(id, t.getTitle(), t.getDescription(), t.getPriority(),
                t.getDueDate(), assigneeId, t.getVersion());
        if (rows == 0) throw new BizException(ErrorCode.VERSION_CONFLICT);
        record(id, "ASSIGN", null, null, "assigneeId",
                oldName == null ? String.valueOf(t.getAssigneeId()) : oldName,
                newName == null ? String.valueOf(assigneeId) : newName, ctx);
        return withNames(taskMapper.selectById(id), null);
    }

    // ---------- 状态机 ----------

    @Transactional
    public Map<String, Object> changeStatus(long id, StatusChangeRequest req, OpContext ctx) {
        Task t = mustGetVisible(id, ctx);
        TaskStatus to = parseStatus(req.getTo());
        TaskStatus from = req.getFrom() == null ? TaskStatus.valueOf(t.getStatus()) : parseStatus(req.getFrom());
        int version = req.getVersion() == null ? t.getVersion() : req.getVersion();

        if (!t.getStatus().equals(from.name())) {
            throw new BizException(ErrorCode.VERSION_CONFLICT, "任务状态已变化，请重新读取",
                    Map.of("current", t.getStatus(), "version", t.getVersion()));
        }
        if (from == to) {
            // 幂等成功：200，不写事件、不动 version（Agent 超时重试不会误报非法迁移）
            return withNames(t, null);
        }
        if (!from.canGoTo(to)) {
            Map<String, Object> data = new LinkedHashMap<>();
            data.put("from", from.name());
            data.put("to", to.name());
            data.put("allowed", from.next().stream().map(Enum::name).toList());
            throw new BizException(ErrorCode.INVALID_TRANSITION,
                    "任务当前状态 " + from.name() + " 不允许直接变更为 " + to.name(), data);
        }
        // 权限矩阵：取消 / 恢复 / 重新打开 仅创建者或管理员
        boolean restricted = to == TaskStatus.CANCELLED || from == TaskStatus.CANCELLED
                || (from == TaskStatus.DONE && to == TaskStatus.IN_PROGRESS);
        if (restricted) mustManage(t, ctx);

        int rows = taskMapper.updateStatus(id, from.name(), to.name(), version);
        if (rows == 0) throw new BizException(ErrorCode.VERSION_CONFLICT);
        record(id, "STATUS_CHANGE", from.name(), to.name(), null, null, null, ctx);
        return withNames(taskMapper.selectById(id), null);
    }

    // ---------- 提醒 ----------

    @Transactional
    public Map<String, Object> remind(long id, OpContext ctx) {
        Task t = mustGetVisible(id, ctx);
        record(id, "REMIND", null, null, null, null, t.getTitle(), ctx);
        String target = t.getAssigneeId() == null ? displayName(t.getCreatorId()) : displayName(t.getAssigneeId());
        log.info("[模拟通知] 提醒 {}：任务「{}」（id={}）", target, t.getTitle(), id);
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("reminded", true);
        data.put("taskId", id);
        data.put("notified", target);
        return data;
    }

    // ---------- 内部工具 ----------

    private Task mustGetVisible(long id, OpContext ctx) {
        Task t = taskMapper.selectById(id);
        if (t == null) throw new BizException(ErrorCode.NOT_FOUND, "任务不存在");
        boolean visible = ctx.isAdmin()
                || ctx.getUserId().equals(t.getCreatorId())
                || ctx.getUserId().equals(t.getAssigneeId());
        // 不可见按不存在处理，避免泄露他人任务的存在性
        if (!visible) throw new BizException(ErrorCode.NOT_FOUND, "任务不存在");
        return t;
    }

    /** 编辑 / 指派 / 取消 / 重新打开：仅创建者或管理员（负责人不可）。 */
    private void mustManage(Task t, OpContext ctx) {
        if (!(ctx.isAdmin() || ctx.getUserId().equals(t.getCreatorId()))) {
            throw new BizException(ErrorCode.FORBIDDEN, "仅创建者或管理员可执行该操作");
        }
    }

    private void mustActiveUser(long userId) {
        SysUser u = userMapper.selectById(userId);
        if (u == null || u.getStatus() == null || u.getStatus() != 1) {
            throw new BizException(ErrorCode.INVALID_ARG, "负责人不存在或已停用", Map.of("assigneeId", userId));
        }
    }

    private void checkDueDate(LocalDate due) {
        if (due != null && !allowPastDueDate && due.isBefore(LocalDate.now())) {
            throw new BizException(ErrorCode.INVALID_ARG, "截止日不能早于今天");
        }
    }

    private TaskStatus parseStatus(String s) {
        try {
            return TaskStatus.valueOf(s);
        } catch (IllegalArgumentException | NullPointerException e) {
            throw new BizException(ErrorCode.INVALID_ARG, "非法状态值: " + s,
                    Map.of("allowed", Arrays.stream(TaskStatus.values()).map(Enum::name).toList()));
        }
    }

    private String normalizeStatus(String s) {
        if (s == null || s.isBlank()) return null;
        return parseStatus(s.trim()).name();
    }

    private String normalizePriority(String p) {
        if (p == null || p.isBlank()) return null;
        String v = p.trim().toUpperCase();
        if (!PRIORITIES.contains(v)) throw new BizException(ErrorCode.INVALID_ARG, "priority 必须是 HIGH/MEDIUM/LOW");
        return v;
    }

    private String displayName(Long uid) {
        if (uid == null) return null;
        SysUser u = userMapper.selectById(uid);
        return u == null ? null : u.getDisplayName();
    }

    private Map<Long, String> displayNames(Set<Long> ids) {
        if (ids.isEmpty()) return Map.of();
        return userMapper.selectBatchIds(ids).stream()
                .collect(Collectors.toMap(SysUser::getId, SysUser::getDisplayName));
    }

    private Map<String, Object> withNames(Task t, Map<Long, String> names) {
        Map<String, Object> m = om.convertValue(t, new TypeReference<LinkedHashMap<String, Object>>() {});
        if (names == null) {
            names = displayNames(Stream.of(t.getCreatorId(), t.getAssigneeId())
                    .filter(Objects::nonNull).collect(Collectors.toSet()));
        }
        m.put("creatorName", names.get(t.getCreatorId()));
        m.put("assigneeName", t.getAssigneeId() == null ? null : names.get(t.getAssigneeId()));
        return m;
    }

    private void record(long taskId, String type, String from, String to,
                        String field, String oldV, String newV, OpContext ctx) {
        TaskEvent e = new TaskEvent();
        e.setTaskId(taskId);
        e.setEventType(type);
        e.setFromStatus(from);
        e.setToStatus(to);
        e.setFieldName(field);
        e.setOldValue(truncate(oldV));
        e.setNewValue(truncate(newV));
        e.setSource(ctx.getSource());
        e.setOperatorId(ctx.getUserId());
        e.setAgentTurnId(ctx.getAgentTurnId());
        eventMapper.insert(e);
    }

    private static String truncate(String s) {
        if (s == null) return null;
        return s.length() <= 255 ? s : s.substring(0, 255);
    }
}
