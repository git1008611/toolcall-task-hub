package com.tcth.user;

import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.tcth.common.BizException;
import com.tcth.common.ErrorCode;
import com.tcth.common.OpContext;
import com.tcth.common.R;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

@RestController
@RequestMapping("/api")
public class UserController {

    private final SysUserMapper userMapper;
    private final UserPreferenceMapper prefMapper;

    public UserController(SysUserMapper userMapper, UserPreferenceMapper prefMapper) {
        this.userMapper = userMapper;
        this.prefMapper = prefMapper;
    }

    @GetMapping("/me")
    public R<Map<String, Object>> me() {
        // 身份统一走 OpContext（支持 user 令牌与 Agent 代理两种通道）
        Long uid = OpContext.current().getUserId();
        SysUser u = userMapper.selectById(uid);
        if (u == null) throw new BizException(ErrorCode.NOT_FOUND, "用户不存在");
        List<UserPreference> prefs = prefMapper.selectList(
                new LambdaQueryWrapper<UserPreference>().eq(UserPreference::getUserId, uid));
        Map<String, String> prefMap = new LinkedHashMap<>();
        for (UserPreference p : prefs) prefMap.put(p.getPrefKey(), p.getPrefValue());
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("id", u.getId());
        data.put("username", u.getUsername());
        data.put("displayName", u.getDisplayName());
        data.put("role", u.getRole());
        data.put("preferences", prefMap);
        return R.ok(data);
    }

    /** 供 Agent 把姓名解析成 ID / 前端指派下拉：只返回 id/displayName，最多 20 条。 */
    @GetMapping("/users")
    public R<List<Map<String, Object>>> users(@RequestParam(required = false) String keyword) {
        LambdaQueryWrapper<SysUser> w = new LambdaQueryWrapper<SysUser>()
                .eq(SysUser::getStatus, 1)
                .orderByAsc(SysUser::getId)
                .last("LIMIT 20");
        if (keyword != null && !keyword.isBlank()) {
            String k = keyword.trim();
            w.and(x -> x.like(SysUser::getDisplayName, k).or().like(SysUser::getUsername, k));
        }
        List<Map<String, Object>> out = new java.util.ArrayList<>();
        for (SysUser u : userMapper.selectList(w)) {
            Map<String, Object> m = new LinkedHashMap<>();
            m.put("id", u.getId());
            m.put("displayName", u.getDisplayName());
            out.add(m);
        }
        return R.ok(out);
    }
}
