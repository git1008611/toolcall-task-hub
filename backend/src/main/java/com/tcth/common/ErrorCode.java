package com.tcth.common;

import lombok.Getter;

@Getter
public enum ErrorCode {
    OK(0, 200, "ok"),
    INVALID_TRANSITION(40001, 400, "非法状态迁移"),
    INVALID_ARG(40002, 400, "参数校验失败"),
    METHOD_NOT_ALLOWED(40003, 405, "请求方法不支持"),
    UNSUPPORTED_MEDIA_TYPE(40004, 415, "不支持的媒体类型"),
    UNAUTHORIZED(40101, 401, "令牌无效或已过期"),
    BAD_CREDENTIALS(40102, 401, "用户名或密码错误"),
    FORBIDDEN(40301, 403, "无权限执行该操作"),
    NOT_FOUND(40401, 404, "资源不存在"),
    VERSION_CONFLICT(40901, 409, "版本冲突，请重试"),
    IDEM_IN_FLIGHT(40902, 409, "幂等键处理中"),
    RATE_LIMITED(42901, 429, "请求过于频繁"),
    INTERNAL(50001, 500, "内部错误");

    private final int code;
    private final int http;
    private final String message;

    ErrorCode(int code, int http, String message) {
        this.code = code;
        this.http = http;
        this.message = message;
    }
}
