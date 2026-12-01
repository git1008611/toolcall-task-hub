package com.tcth.task;

import com.tcth.common.OpContext;
import com.tcth.common.R;
import jakarta.validation.Valid;
import org.springframework.web.bind.annotation.*;

import java.util.List;
import java.util.Map;

/**
 * API 契约见设计文档 3.6。Controller 只做参数绑定与信封包装，
 * 权限/状态机/审计/幂等全部在 TaskService。
 */
@RestController
@RequestMapping("/api/tasks")
public class TaskController {

    private final TaskService taskService;

    public TaskController(TaskService taskService) {
        this.taskService = taskService;
    }

    @GetMapping
    public R<Map<String, Object>> list(TaskQuery query) {
        return R.ok(taskService.list(query, OpContext.current()));
    }

    @PostMapping
    public R<Map<String, Object>> create(@Valid @RequestBody TaskCreateRequest req,
                                         @RequestHeader(value = "Idempotency-Key", required = false) String idemKey) {
        return R.ok(taskService.create(req, OpContext.current(), idemKey));
    }

    @GetMapping("/{id}")
    public R<Map<String, Object>> detail(@PathVariable long id) {
        return R.ok(taskService.detail(id, OpContext.current()));
    }

    @PutMapping("/{id}")
    public R<Map<String, Object>> update(@PathVariable long id, @Valid @RequestBody TaskUpdateRequest req) {
        return R.ok(taskService.update(id, req, OpContext.current()));
    }

    @PatchMapping("/{id}/status")
    public R<Map<String, Object>> changeStatus(@PathVariable long id, @Valid @RequestBody StatusChangeRequest req) {
        return R.ok(taskService.changeStatus(id, req, OpContext.current()));
    }

    @GetMapping("/{id}/transitions")
    public R<Map<String, Object>> transitions(@PathVariable long id) {
        return R.ok(taskService.transitions(id, OpContext.current()));
    }

    @PatchMapping("/{id}/assignee")
    public R<Map<String, Object>> assign(@PathVariable long id, @RequestBody AssignRequest req) {
        return R.ok(taskService.assign(id, req.getAssigneeId(), OpContext.current()));
    }

    @PostMapping("/{id}/remind")
    public R<Map<String, Object>> remind(@PathVariable long id) {
        return R.ok(taskService.remind(id, OpContext.current()));
    }

    @GetMapping("/{id}/events")
    public R<List<Map<String, Object>>> events(@PathVariable long id) {
        return R.ok(taskService.events(id, OpContext.current()));
    }
}
