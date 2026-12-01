package com.tcth.internal;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("tool_call_log")
public class ToolCallLog {
    @TableId(type = IdType.AUTO)
    private Long id;
    private String turnId;
    private Integer seq;
    private String toolName;
    private String toolCallId;
    private String argsJson;
    private String resultJson;
    private Integer ok;
    private String errorCode;
    private Integer retryCount;
    private String idemKey;
    private Integer latencyMs;
    private LocalDateTime createdAt;
}
