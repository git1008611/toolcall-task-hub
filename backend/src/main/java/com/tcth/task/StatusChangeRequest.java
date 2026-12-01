package com.tcth.task;

import jakarta.validation.constraints.NotBlank;
import lombok.Data;

/** PATCH /status：from/version 可选（缺省取服务端当前值），显式传参用于并发条件更新。 */
@Data
public class StatusChangeRequest {
    @NotBlank(message = "to 不能为空")
    private String to;
    private String from;
    private Integer version;
}
