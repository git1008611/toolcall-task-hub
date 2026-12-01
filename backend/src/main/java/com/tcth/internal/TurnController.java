package com.tcth.internal;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.tcth.common.BizException;
import com.tcth.common.ErrorCode;
import com.tcth.common.OpContext;
import com.tcth.common.R;
import com.tcth.user.SysUser;
import com.tcth.user.SysUserMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * 排查用接口：这轮对话到底做了什么（设计文档 3.5）。
 * 上报只允许服务令牌；查询允许登录用户（本人或 ADMIN）。
 */
@Slf4j
@RestController
public class TurnController {

    /** args_json / result_json 单列上限（字符）：超过则落合法 JSON 包装而不是硬截断。 */
    private static final int JSON_MAX_CHARS = 60_000;
    private static final int JSON_PREVIEW_CHARS = 2_000;

    private final AgentTurnMapper turnMapper;
    private final ToolCallLogMapper toolMapper;
    private final SysUserMapper userMapper;
    private final ObjectMapper om;

    public TurnController(AgentTurnMapper turnMapper, ToolCallLogMapper toolMapper,
                          SysUserMapper userMapper, ObjectMapper om) {
        this.turnMapper = turnMapper;
        this.toolMapper = toolMapper;
        this.userMapper = userMapper;
        this.om = om;
    }

    @PostMapping("/internal/turns")
    @Transactional
    public R<Map<String, Object>> report(@RequestBody TurnReportRequest req) {
        OpContext ctx = OpContext.current();
        if (!ctx.isProxy()) {
            throw new BizException(ErrorCode.FORBIDDEN, "trace 上报只接受 Agent 服务令牌");
        }
        if (req.getTurnId() == null || req.getTurnId().isBlank()) {
            throw new BizException(ErrorCode.INVALID_ARG, "turnId 不能为空");
        }
        // 两列都是 VARCHAR(40)：超长一律截断，避免 Data too long 把整轮 trace 回滚
        String turnId = truncate(req.getTurnId(), OpContext.TURN_ID_MAX_LEN);
        Long dup = turnMapper.selectCount(new LambdaQueryWrapper<AgentTurn>()
                .eq(AgentTurn::getTurnId, turnId));
        if (dup != null && dup > 0) {
            // 上报可能重试：同 turnId 直接幂等返回
            return R.ok(Map.of("turnId", turnId, "deduplicated", true));
        }

        AgentTurn t = new AgentTurn();
        t.setTurnId(turnId);
        t.setSessionId(truncate(req.getSessionId(), OpContext.TURN_ID_MAX_LEN));
        t.setUserId(req.getUserId() != null ? req.getUserId() : ctx.getUserId());
        t.setUserInput(truncate(req.getUserInput(), 1000));
        t.setModel(truncate(req.getModel(), 48));
        t.setIterations(req.getIterations() == null ? 0 : req.getIterations());
        t.setToolCallCnt(req.getToolCallCnt() == null ? 0 : req.getToolCallCnt());
        t.setPromptTokens(req.getPromptTokens());
        t.setCompletionTokens(req.getCompletionTokens());
        t.setStatus(req.getStatus() == null ? "OK" : truncate(req.getStatus(), 16));
        t.setErrorCode(truncate(req.getErrorCode(), 32));
        t.setLatencyMs(req.getLatencyMs());
        try {
            turnMapper.insert(t);
        } catch (org.springframework.dao.DuplicateKeyException dupKey) {
            // 并发上报同 turnId：selectCount 与 insert 之间有竞态，唯一键兜底后按幂等处理
            return R.ok(Map.of("turnId", turnId, "deduplicated", true));
        }

        int n = 0;
        if (req.getToolCalls() != null) {
            for (TurnReportRequest.ToolCallItem item : req.getToolCalls()) {
                ToolCallLog log = new ToolCallLog();
                log.setTurnId(turnId);
                log.setSeq(item.getSeq());
                log.setToolName(truncate(item.getToolName(), 40));
                log.setToolCallId(truncate(item.getToolCallId(), 64));
                log.setArgsJson(jsonSafe(item.getArgsJson()));
                log.setResultJson(jsonSafe(item.getResultJson()));
                log.setOk(Boolean.TRUE.equals(item.getOk()) ? 1 : 0);
                log.setErrorCode(truncate(item.getErrorCode(), 32));
                log.setRetryCount(item.getRetryCount() == null ? 0 : item.getRetryCount());
                log.setIdemKey(truncate(item.getIdemKey(), 80));
                log.setLatencyMs(item.getLatencyMs());
                try {
                    toolMapper.insert(log);
                } catch (org.springframework.dao.DuplicateKeyException dupKey) {
                    // tool_call_log 的 uk_idem 是「副作用只发生一次」的副账；
                    // 同一幂等键在后续 turn 再次出现属于正常（例如重复的相同请求），
                    // 落日志时降级为不带幂等键，真正的去重由 idem_record 负责。
                    log.setIdemKey(null);
                    toolMapper.insert(log);
                }
                n++;
            }
        }
        log.info("trace 落库 turn={} tools={} status={}", turnId, n, t.getStatus());
        return R.ok(Map.of("turnId", turnId, "toolCalls", n));
    }

    @GetMapping("/api/agent/turns/{turnId}")
    public R<Map<String, Object>> get(@PathVariable String turnId) {
        OpContext ctx = OpContext.current();
        AgentTurn t = turnMapper.selectOne(new LambdaQueryWrapper<AgentTurn>().eq(AgentTurn::getTurnId, turnId));
        if (t == null) throw new BizException(ErrorCode.NOT_FOUND, "turn 不存在");
        if (!ctx.isAdmin() && !ctx.getUserId().equals(t.getUserId())) {
            throw new BizException(ErrorCode.NOT_FOUND, "turn 不存在");
        }
        List<ToolCallLog> calls = toolMapper.selectList(new LambdaQueryWrapper<ToolCallLog>()
                .eq(ToolCallLog::getTurnId, turnId).orderByAsc(ToolCallLog::getSeq));
        Map<Long, String> names = userMapper.selectBatchIds(List.of(t.getUserId())).stream()
                .collect(Collectors.toMap(SysUser::getId, SysUser::getDisplayName));
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("turnId", t.getTurnId());
        data.put("sessionId", t.getSessionId());
        data.put("userId", t.getUserId());
        data.put("userName", names.get(t.getUserId()));
        data.put("userInput", t.getUserInput());
        data.put("status", t.getStatus());
        data.put("errorCode", t.getErrorCode());
        data.put("iterations", t.getIterations());
        data.put("toolCallCnt", t.getToolCallCnt());
        data.put("latencyMs", t.getLatencyMs());
        data.put("usage", Map.of("promptTokens", t.getPromptTokens() == null ? 0 : t.getPromptTokens(),
                "completionTokens", t.getCompletionTokens() == null ? 0 : t.getCompletionTokens()));
        data.put("toolCalls", calls);
        return R.ok(data);
    }

    private static String truncate(String s, int max) {
        if (s == null) return null;
        return s.length() <= max ? s : s.substring(0, max);
    }

    /**
     * 超长 JSON 不按字符硬切（会切出非法 JSON）：落一个合法的裁剪包装，
     * 完整长度留在 size 里，排查时仍能看到前后文。
     */
    private String jsonSafe(String s) {
        if (s == null) return null;
        if (s.length() <= JSON_MAX_CHARS) return s;
        ObjectNode n = om.createObjectNode();
        n.put("_truncated", true);
        n.put("size", s.length());
        n.put("preview", s.substring(0, JSON_PREVIEW_CHARS));
        return n.toString();
    }
}
