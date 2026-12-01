package com.tcth.internal;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("agent_turn")
public class AgentTurn {
    @TableId(type = IdType.AUTO)
    private Long id;
    private String turnId;
    private String sessionId;
    private Long userId;
    private String userInput;
    private String model;
    private Integer iterations;
    private Integer toolCallCnt;
    private Integer promptTokens;
    private Integer completionTokens;
    private String status;
    private String errorCode;
    private Integer latencyMs;
    private LocalDateTime createdAt;
}
