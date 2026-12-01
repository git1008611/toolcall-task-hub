package com.tcth.auth;

/**
 * 认证主体：身份只来自验签后的令牌。
 * proxy=true 表示「Agent 服务令牌 + X-On-Behalf-Of 代理」，权限基于被代理用户，
 * 审计 source 由它自动决定（AGENT），不由客户端自报。
 */
public record AuthPrincipal(Long userId, String role, boolean proxy) {
}
