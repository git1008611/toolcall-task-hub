package com.tcth.internal;

import lombok.Data;

import java.util.List;

/** Agent 上报一次对话的 trace（设计文档 3.5 / 4.9）。 */
@Data
public class TurnReportRequest {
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
    private List<ToolCallItem> toolCalls;

    @Data
    public static class ToolCallItem {
        private Integer seq;
        private String toolName;
        private String toolCallId;
        private String argsJson;
        private String resultJson;
        private Boolean ok;
        private String errorCode;
        private Integer retryCount;
        private String idemKey;
        private Integer latencyMs;
    }
}
