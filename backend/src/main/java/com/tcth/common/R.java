package com.tcth.common;

import lombok.Data;
import java.util.UUID;

@Data
public class R<T> {
    private int code;
    private String message;
    private T data;
    private String requestId;

    public static <T> R<T> ok(T data) {
        R<T> r = new R<>();
        r.code = 0;
        r.message = "ok";
        r.data = data;
        r.requestId = "req_" + UUID.randomUUID().toString().substring(0, 8);
        return r;
    }

    public static <T> R<T> fail(int code, String message, T data) {
        R<T> r = new R<>();
        r.code = code;
        r.message = message;
        r.data = data;
        r.requestId = "req_" + UUID.randomUUID().toString().substring(0, 8);
        return r;
    }
}
