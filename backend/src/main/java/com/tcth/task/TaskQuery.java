package com.tcth.task;

import lombok.Data;
import org.springframework.format.annotation.DateTimeFormat;

import java.time.LocalDate;

@Data
public class TaskQuery {
    private String status;
    private String priority;
    private Long assigneeId;
    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
    private LocalDate dueBefore;
    @DateTimeFormat(iso = DateTimeFormat.ISO.DATE)
    private LocalDate dueAfter;
    private String keyword;
    private Integer page;
    private Integer size;
}
