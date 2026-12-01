package com.tcth.task;

import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;

import java.time.LocalDate;

@Data
public class TaskCreateRequest {
    @NotBlank(message = "标题不能为空")
    @Size(max = 120, message = "标题最长 120 字")
    private String title;

    @Size(max = 2000, message = "描述最长 2000 字")
    private String description;

    @Pattern(regexp = "HIGH|MEDIUM|LOW", message = "priority 必须是 HIGH/MEDIUM/LOW")
    private String priority;

    private Long assigneeId;
    private LocalDate dueDate;
}
