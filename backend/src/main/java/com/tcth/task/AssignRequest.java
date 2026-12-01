package com.tcth.task;

import lombok.Data;

/** PATCH /assignee：assigneeId=null 表示取消指派。 */
@Data
public class AssignRequest {
    private Long assigneeId;
}
