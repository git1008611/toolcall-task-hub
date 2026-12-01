package com.tcth.auth;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.tcth.common.ErrorCode;
import com.tcth.common.R;
import com.tcth.user.SysUser;
import com.tcth.user.SysUserMapper;
import io.jsonwebtoken.Claims;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.List;

/**
 * 双通道鉴权（设计文档 3.3）：
 * - user 令牌：aud=user，身份即令牌主体；
 * - service 令牌：aud=service，必须带 X-On-Behalf-Of，权限取自**被代理用户**。
 * 无有效服务令牌时，X-On-Behalf-Of 被完全忽略（防代理头伪造）。
 */
@Component
public class DualChannelAuthFilter extends OncePerRequestFilter {

    private final JwtUtil jwtUtil;
    private final SysUserMapper userMapper;
    private final ObjectMapper om = new ObjectMapper();

    public DualChannelAuthFilter(JwtUtil jwtUtil, SysUserMapper userMapper) {
        this.jwtUtil = jwtUtil;
        this.userMapper = userMapper;
    }

    @Override
    protected void doFilterInternal(HttpServletRequest req, HttpServletResponse res, FilterChain chain)
            throws ServletException, IOException {
        String header = req.getHeader("Authorization");
        if (header == null || !header.startsWith("Bearer ")) {
            chain.doFilter(req, res);
            return;
        }
        String token = header.substring(7);
        AuthPrincipal principal = null;
        String failMessage = "令牌无效或已过期";

        // 先用 user 密钥验；失败再试 service 密钥（两把密钥分离，aud 隔离）
        try {
            Claims c = jwtUtil.parseUserToken(token);
            principal = new AuthPrincipal(Long.valueOf(c.getSubject()), c.get("role", String.class), false);
        } catch (Exception userFail) {
            try {
                Claims c = jwtUtil.parseServiceToken(token);
                String onBehalf = req.getHeader("X-On-Behalf-Of");
                if (onBehalf == null || onBehalf.isBlank()) {
                    failMessage = "service token requires X-On-Behalf-Of";
                } else {
                    SysUser u;
                    try {
                        u = userMapper.selectById(Long.valueOf(onBehalf.trim()));
                    } catch (NumberFormatException e) {
                        u = null;
                    }
                    if (u == null || u.getStatus() == null || u.getStatus() != 1) {
                        failMessage = "被代理用户不存在或已停用";
                    } else {
                        principal = new AuthPrincipal(u.getId(), u.getRole(), true);
                    }
                }
            } catch (Exception serviceFail) {
                // 两把密钥都验不过：保持未认证
            }
        }

        if (principal == null) {
            res.setStatus(401);
            res.setContentType("application/json;charset=UTF-8");
            res.getWriter().write(om.writeValueAsString(
                    R.fail(ErrorCode.UNAUTHORIZED.getCode(), failMessage, null)));
            return;
        }

        var auth = new UsernamePasswordAuthenticationToken(
                principal, null, List.of(new SimpleGrantedAuthority("ROLE_" + principal.role())));
        SecurityContextHolder.getContext().setAuthentication(auth);
        chain.doFilter(req, res);
    }
}
