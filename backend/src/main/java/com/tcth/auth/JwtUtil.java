package com.tcth.auth;

import io.jsonwebtoken.Claims;
import io.jsonwebtoken.Jwts;
import io.jsonwebtoken.SignatureAlgorithm;
import io.jsonwebtoken.security.Keys;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.security.Key;
import java.util.Date;

/**
 * 双令牌：user JWT（浏览器/前端直连，aud=user，2h）与
 * service JWT（Agent 代理调用，aud=service，5min），两者用**不同密钥**。
 */
@Component
public class JwtUtil {

    private final Key userKey;
    private final long userTtlSeconds;
    private final Key serviceKey;
    private final long serviceTtlSeconds;

    public JwtUtil(@Value("${tcth.jwt.user-secret}") String userSecret,
                   @Value("${tcth.jwt.user-ttl-seconds}") long userTtl,
                   @Value("${tcth.jwt.service-secret}") String serviceSecret,
                   @Value("${tcth.jwt.service-ttl-seconds:300}") long serviceTtl) {
        this.userKey = Keys.hmacShaKeyFor(userSecret.getBytes(StandardCharsets.UTF_8));
        this.userTtlSeconds = userTtl;
        this.serviceKey = Keys.hmacShaKeyFor(serviceSecret.getBytes(StandardCharsets.UTF_8));
        this.serviceTtlSeconds = serviceTtl;
    }

    public String issueUserToken(Long userId, String role) {
        long now = System.currentTimeMillis();
        return Jwts.builder()
                .setSubject(String.valueOf(userId))
                .claim("role", role)
                .setAudience("user")
                .setIssuedAt(new Date(now))
                .setExpiration(new Date(now + userTtlSeconds * 1000))
                .signWith(userKey, SignatureAlgorithm.HS256)
                .compact();
    }

    /** Agent 服务令牌：不含用户身份，只证明「我是可信的 Agent 服务」。 */
    public String issueServiceToken() {
        long now = System.currentTimeMillis();
        return Jwts.builder()
                .setSubject("agent")
                .claim("scope", "task:proxy")
                .setIssuer("agent")
                .setAudience("service")
                .setIssuedAt(new Date(now))
                .setExpiration(new Date(now + serviceTtlSeconds * 1000))
                .signWith(serviceKey, SignatureAlgorithm.HS256)
                .compact();
    }

    /** 只验签不限定 aud，由调用方按 aud 分流（user / service）。 */
    public Claims parse(String token, boolean service) {
        return Jwts.parserBuilder()
                .setSigningKey(service ? serviceKey : userKey)
                .build()
                .parseClaimsJws(token)
                .getBody();
    }

    public Claims parseUserToken(String token) {
        return Jwts.parserBuilder()
                .setSigningKey(userKey)
                .requireAudience("user")
                .build()
                .parseClaimsJws(token)
                .getBody();
    }

    public Claims parseServiceToken(String token) {
        return Jwts.parserBuilder()
                .setSigningKey(serviceKey)
                .requireAudience("service")
                .build()
                .parseClaimsJws(token)
                .getBody();
    }
}
