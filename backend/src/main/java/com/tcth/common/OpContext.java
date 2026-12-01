package com.tcth.common;

import com.tcth.auth.AuthPrincipal;
import lombok.Getter;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.web.context.request.RequestContextHolder;
import org.springframework.web.context.request.ServletRequestAttributes;

/**
 * 操作上下文：身份只取自已验签的 SecurityContext，绝不来自请求体。
 * proxy=true（服务令牌 + X-On-Behalf-Of）时 source 自动为 AGENT，客户端无法自报。
 * agentTurnId 读 X-Turn-Id 头（Agent 侧一定会带），用于审计串联同一轮对话。
 */
@Getter
public class OpContext {
    private final Long userId;
    private final String role;
    private final boolean proxy;
    private final String source;
    private final String agentTurnId;

    public OpContext(Long userId, String role, boolean proxy, String source, String agentTurnId) {
        this.userId = userId;
        this.role = role;
        this.proxy = proxy;
        this.source = source;
        this.agentTurnId = agentTurnId;
    }

    /** task_event.agent_turn_id / agent_turn.turn_id 均为 VARCHAR(40)：超长头必须截断，否则写库 500 并回滚业务。 */
    public static final int TURN_ID_MAX_LEN = 40;

    public boolean isAdmin() {
        return "ADMIN".equals(role);
    }

    private static String truncate(String s, int max) {
        return s == null || s.length() <= max ? s : s.substring(0, max);
    }

    public static OpContext current() {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (auth == null) throw new BizException(ErrorCode.UNAUTHORIZED);

        Long uid;
        String role;
        boolean proxy = false;
        if (auth.getPrincipal() instanceof AuthPrincipal p) {
            uid = p.userId();
            role = p.role();
            proxy = p.proxy();
        } else if (auth.getPrincipal() instanceof Long id) {
            uid = id;
            role = auth.getAuthorities().stream().findFirst()
                    .map(a -> a.getAuthority().replaceFirst("^ROLE_", "")).orElse("USER");
        } else {
            throw new BizException(ErrorCode.UNAUTHORIZED);
        }

        String turnId = null;
        if (RequestContextHolder.getRequestAttributes() instanceof ServletRequestAttributes sra) {
            turnId = truncate(sra.getRequest().getHeader("X-Turn-Id"), TURN_ID_MAX_LEN);
        }
        return new OpContext(uid, role, proxy, proxy ? "AGENT" : "WEB", turnId);
    }
}
