package com.tcth.common;

import lombok.extern.slf4j.Slf4j;
import org.springframework.http.ResponseEntity;
import org.springframework.validation.FieldError;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

import java.util.HashMap;
import java.util.Map;

@Slf4j
@RestControllerAdvice
public class GlobalExceptionHandler {

    @ExceptionHandler(BizException.class)
    public ResponseEntity<R<Object>> biz(BizException e) {
        ErrorCode ec = e.getErrorCode();
        return ResponseEntity.status(ec.getHttp())
                .body(R.fail(ec.getCode(), e.getMessage(), e.getData()));
    }

    @ExceptionHandler(MethodArgumentNotValidException.class)
    public ResponseEntity<R<Object>> valid(MethodArgumentNotValidException e) {
        Map<String, String> fields = new HashMap<>();
        for (FieldError fe : e.getBindingResult().getFieldErrors()) {
            fields.put(fe.getField(), fe.getDefaultMessage());
        }
        return ResponseEntity.status(400)
                .body(R.fail(ErrorCode.INVALID_ARG.getCode(), "参数校验失败", fields));
    }

    @ExceptionHandler(org.springframework.http.converter.HttpMessageNotReadableException.class)
    public ResponseEntity<R<Object>> unreadable(org.springframework.http.converter.HttpMessageNotReadableException e) {
        return ResponseEntity.status(400)
                .body(R.fail(ErrorCode.INVALID_ARG.getCode(), "请求体格式错误或缺失", null));
    }

    @ExceptionHandler(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException.class)
    public ResponseEntity<R<Object>> typeMismatch(org.springframework.web.method.annotation.MethodArgumentTypeMismatchException e) {
        return ResponseEntity.status(400)
                .body(R.fail(ErrorCode.INVALID_ARG.getCode(), "参数类型错误: " + e.getName(), null));
    }

    @ExceptionHandler(org.springframework.web.bind.MissingServletRequestParameterException.class)
    public ResponseEntity<R<Object>> missingParam(org.springframework.web.bind.MissingServletRequestParameterException e) {
        return ResponseEntity.status(400)
                .body(R.fail(ErrorCode.INVALID_ARG.getCode(), "缺少参数: " + e.getParameterName(), null));
    }

    @ExceptionHandler(org.springframework.web.HttpRequestMethodNotSupportedException.class)
    public ResponseEntity<R<Object>> methodNotAllowed(org.springframework.web.HttpRequestMethodNotSupportedException e) {
        return ResponseEntity.status(405)
                .body(R.fail(ErrorCode.METHOD_NOT_ALLOWED.getCode(),
                        "不支持的请求方法: " + e.getMethod(), null));
    }

    @ExceptionHandler(org.springframework.web.HttpMediaTypeNotSupportedException.class)
    public ResponseEntity<R<Object>> mediaTypeNotSupported(org.springframework.web.HttpMediaTypeNotSupportedException e) {
        return ResponseEntity.status(415)
                .body(R.fail(ErrorCode.UNSUPPORTED_MEDIA_TYPE.getCode(),
                        "不支持的请求体类型: " + e.getContentType(), null));
    }

    @ExceptionHandler({org.springframework.web.servlet.resource.NoResourceFoundException.class,
            org.springframework.web.servlet.NoHandlerFoundException.class})
    public ResponseEntity<R<Object>> noResource(Exception e) {
        return ResponseEntity.status(404)
                .body(R.fail(ErrorCode.NOT_FOUND.getCode(), "资源不存在", null));
    }

    @ExceptionHandler(Exception.class)
    public ResponseEntity<R<Object>> other(Exception e) {
        log.error("unhandled exception", e);
        return ResponseEntity.status(500)
                .body(R.fail(ErrorCode.INTERNAL.getCode(), "内部错误", null));
    }
}
