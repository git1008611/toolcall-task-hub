import java.sql.*;

/** 一次性清理 D2 验收产生的测试数据（D2* 任务及其事件、d2-* 幂等键），恢复种子 12 条。 */
public class D2Cleanup {
    public static void main(String[] args) throws Exception {
        String url = "jdbc:mysql://127.0.0.1:13306/tcth?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai&characterEncoding=utf8";
        try (Connection c = DriverManager.getConnection(url, "root", "root");
             Statement s = c.createStatement()) {
            int ev = s.executeUpdate("DELETE FROM task_event WHERE task_id IN (SELECT id FROM task WHERE title LIKE 'D2%')");
            int t = s.executeUpdate("DELETE FROM task WHERE title LIKE 'D2%'");
            int idem = s.executeUpdate("DELETE FROM idem_record WHERE idem_key LIKE 'd2-%'");
            ResultSet rs = s.executeQuery("SELECT COUNT(*) FROM task");
            rs.next();
            System.out.println("deleted events=" + ev + " tasks=" + t + " idem=" + idem + " remaining_tasks=" + rs.getInt(1));
        }
    }
}
