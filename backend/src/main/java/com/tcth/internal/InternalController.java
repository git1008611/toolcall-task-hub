package com.tcth.internal;

import com.tcth.auth.JwtUtil;
import com.tcth.common.BizException;
import com.tcth.common.ErrorCode;
import com.tcth.common.R;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.Map;

/**
 * 仅 Agent 服务调用的内部接口。
 * /internal/token 用共享密钥换 5 分钟服务令牌（生产应换 KMS/密钥轮换 + 内网 ACL）。
 */
@Slf4j
@RestController
@RequestMapping("/internal")
public class InternalController {

    private final JwtUtil jwtUtil;
    private final String sharedSecret;

    public InternalController(JwtUtil jwtUtil, @Value("${tcth.internal.shared-secret}") String sharedSecret) {
        this.jwtUtil = jwtUtil;
        this.sharedSecret = sharedSecret;
    }

    @PostMapping("/token")
    public R<Map<String, Object>> issue(@RequestHeader(value = "X-Service-Secret", required = false) String secret) {
        if (secret == null || !secret.equals(sharedSecret)) {
            log.warn("internal/token 拒绝：共享密钥不匹配");
            throw new BizException(ErrorCode.UNAUTHORIZED, "共享密钥无效");
        }
        String token = jwtUtil.issueServiceToken();
        Map<String, Object> data = new LinkedHashMap<>();
        data.put("token", token);
        data.put("aud", "service");
        data.put("scope", "task:proxy");
        data.put("expiresIn", 300);
        return R.ok(data);
    }
}
