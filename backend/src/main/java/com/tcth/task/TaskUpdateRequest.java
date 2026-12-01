package com.tcth.task;

import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;
import lombok.Data;

import java.time.LocalDate;

/** PUT 编辑：null 字段视为不修改；清空描述请传空字符串。 */
@Data
public class TaskUpdateRequest {
    @Size(max = 120, message = "标题最长 120 字")
    private String title;

    @Size(max = 2000, message = "描述最长 2000 字")
    private String description;

    @Pattern(regexp = "HIGH|MEDIUM|LOW", message = "priority 必须是 HIGH/MEDIUM/LOW")
    private String priority;

    private LocalDate dueDate;

    /** true = 清空截止日（due_date 置 NULL，写一条 EDIT 审计）；默认 null/false 保持「null 不修改」。 */
    private Boolean clearDueDate;
}
