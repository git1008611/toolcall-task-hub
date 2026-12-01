package com.tcth.task;

import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.LocalDate;
import java.util.List;

@Mapper
public interface TaskMapper extends BaseMapper<Task> {

    /**
     * 状态变更一条 SQL 定胜负（附录 H.2）：0 行 → 40901 版本冲突。
     * closed_at 仅在迁入 CLOSED 时打点。
     */
    @Update("UPDATE task SET status = #{to}, version = version + 1, " +
            "closed_at = IF(#{to} = 'CLOSED', NOW(3), closed_at) " +
            "WHERE id = #{id} AND status = #{from} AND version = #{version}")
    int updateStatus(@Param("id") long id, @Param("from") String from,
                     @Param("to") String to, @Param("version") int version);

    /** 编辑/指派共用：整行字段覆盖 + 乐观锁条件更新。0 行 → 40901。 */
    @Update("UPDATE task SET title = #{title}, description = #{description}, priority = #{priority}, " +
            "due_date = #{dueDate}, assignee_id = #{assigneeId}, version = version + 1 " +
            "WHERE id = #{id} AND version = #{version}")
    int updateFields(@Param("id") long id, @Param("title") String title,
                     @Param("description") String description, @Param("priority") String priority,
                     @Param("dueDate") LocalDate dueDate, @Param("assigneeId") Long assigneeId,
                     @Param("version") int version);

    /**
     * DataScope 在 Mapper 层强制拼（设计文档 3.3）：非 ADMIN 必带
     * creator_id = uid OR assignee_id = uid，Service 无法绕过。
     */
    @Select("<script>" +
            "SELECT * FROM task" +
            "<where>" +
            "<if test='admin == false'> AND (creator_id = #{uid} OR assignee_id = #{uid})</if>" +
            "<if test='status != null'> AND status = #{status}</if>" +
            "<if test='priority != null'> AND priority = #{priority}</if>" +
            "<if test='assigneeId != null'> AND assignee_id = #{assigneeId}</if>" +
            "<if test='dueBefore != null'> AND due_date &lt;= #{dueBefore}</if>" +
            "<if test='dueAfter != null'> AND due_date &gt;= #{dueAfter}</if>" +
            "<if test='keyword != null'> AND (title LIKE CONCAT('%',#{keyword},'%') OR description LIKE CONCAT('%',#{keyword},'%'))</if>" +
            "</where>" +
            " ORDER BY id DESC LIMIT #{offset}, #{size}" +
            "</script>")
    List<Task> selectScoped(@Param("uid") long uid, @Param("admin") boolean admin,
                            @Param("status") String status, @Param("priority") String priority,
                            @Param("assigneeId") Long assigneeId,
                            @Param("dueBefore") LocalDate dueBefore, @Param("dueAfter") LocalDate dueAfter,
                            @Param("keyword") String keyword,
                            @Param("offset") long offset, @Param("size") int size);

    @Select("<script>" +
            "SELECT COUNT(*) FROM task" +
            "<where>" +
            "<if test='admin == false'> AND (creator_id = #{uid} OR assignee_id = #{uid})</if>" +
            "<if test='status != null'> AND status = #{status}</if>" +
            "<if test='priority != null'> AND priority = #{priority}</if>" +
            "<if test='assigneeId != null'> AND assignee_id = #{assigneeId}</if>" +
            "<if test='dueBefore != null'> AND due_date &lt;= #{dueBefore}</if>" +
            "<if test='dueAfter != null'> AND due_date &gt;= #{dueAfter}</if>" +
            "<if test='keyword != null'> AND (title LIKE CONCAT('%',#{keyword},'%') OR description LIKE CONCAT('%',#{keyword},'%'))</if>" +
            "</where>" +
            "</script>")
    long countScoped(@Param("uid") long uid, @Param("admin") boolean admin,
                     @Param("status") String status, @Param("priority") String priority,
                     @Param("assigneeId") Long assigneeId,
                     @Param("dueBefore") LocalDate dueBefore, @Param("dueAfter") LocalDate dueAfter,
                     @Param("keyword") String keyword);
}
