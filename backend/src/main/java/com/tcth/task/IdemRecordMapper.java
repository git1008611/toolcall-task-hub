package com.tcth.task;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Insert;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Update;

@Mapper
public interface IdemRecordMapper extends BaseMapper<IdemRecord> {

    /** 影响行数=1 → 首次执行；=0 → 已存在（DONE 回放 / IN_FLIGHT 409）。与业务同事务。 */
    @Insert("INSERT IGNORE INTO idem_record(idem_key, scope, status) VALUES(#{key}, #{scope}, 'IN_FLIGHT')")
    int insertIgnore(@Param("key") String key, @Param("scope") String scope);

    @Update("UPDATE idem_record SET status = 'DONE', response_json = #{json} WHERE idem_key = #{key}")
    int markDone(@Param("key") String key, @Param("json") String json);
}
