package com.tcth.task;

import com.baomidou.mybatisplus.annotation.IdType;
import com.baomidou.mybatisplus.annotation.TableId;
import com.baomidou.mybatisplus.annotation.TableName;
import lombok.Data;

import java.time.LocalDateTime;

@Data
@TableName("idem_record")
public class IdemRecord {
    @TableId(value = "idem_key", type = IdType.INPUT)
    private String idemKey;
    private String scope;          // 如 task:create
    private String responseJson;
    private String status;         // DONE / IN_FLIGHT
    private LocalDateTime createdAt;
}
