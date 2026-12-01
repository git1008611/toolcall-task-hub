package com.tcth.task;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("task_event")
public class TaskEvent {
    @TableId(type = IdType.AUTO)
    private Long id;
    private Long taskId;
    private String eventType;      // CREATE / STATUS_CHANGE / ASSIGN / EDIT / REMIND
    private String fromStatus;
    private String toStatus;
    private String fieldName;
    private String oldValue;
    private String newValue;
    private String source;         // WEB / AGENT / SYSTEM（由鉴权模式决定）
    private Long operatorId;
    private String agentSessionId;
    private String agentTurnId;
    private String toolCallId;
    private String requestId;
    private LocalDateTime createdAt;
}
