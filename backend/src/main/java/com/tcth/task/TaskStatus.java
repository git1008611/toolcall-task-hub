package com.tcth.task;

import java.util.Collections;
import java.util.EnumSet;
import java.util.Map;
import java.util.Set;

/**
 * 5 态状态机（设计文档 3.2 / 附录 H.1）：迁移表驱动，不允许 if-else 堆叠。
 * 同状态变更 canGoTo 返回 true —— 按幂等成功处理（200，不写事件、不动 version）。
 */
public enum TaskStatus {
    TODO, IN_PROGRESS, DONE, CLOSED, CANCELLED;

    private static final Map<TaskStatus, Set<TaskStatus>> NEXT = Map.of(
            TODO,        EnumSet.of(IN_PROGRESS, CANCELLED),
            IN_PROGRESS, EnumSet.of(DONE, CANCELLED, TODO),
            DONE,        EnumSet.of(CLOSED, IN_PROGRESS),
            CANCELLED,   EnumSet.of(TODO),
            CLOSED,      EnumSet.noneOf(TaskStatus.class));

    public boolean canGoTo(TaskStatus to) {
        return this == to || NEXT.get(this).contains(to);
    }

    public Set<TaskStatus> next() {
        return Collections.unmodifiableSet(NEXT.get(this));
    }
}
