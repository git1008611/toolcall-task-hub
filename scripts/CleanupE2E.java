import java.sql.*;

/** 清理验收产生的任务（标题以 E2E / D4验收 开头）与其事件、幂等记录。
 *  只用 ASCII 前缀匹配：单文件源码启动器按平台编码读源码，中文会变乱码。 */
public class CleanupE2E {
    public static void main(String[] args) throws Exception {
        String url = "jdbc:mysql://127.0.0.1:13306/tcth?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai&characterEncoding=utf8";
        String cond = "title LIKE 'E2E%' OR title LIKE 'D4%' OR title LIKE 'DEBUG%'";
        try (Connection c = DriverManager.getConnection(url, "root", "root"); Statement s = c.createStatement()) {
            int ev = s.executeUpdate("DELETE FROM task_event WHERE task_id IN (SELECT id FROM task WHERE " + cond + ")");
            int t = s.executeUpdate("DELETE FROM task WHERE " + cond);
            int idem = s.executeUpdate("DELETE FROM idem_record WHERE idem_key LIKE 'web-%'");
            ResultSet rs = s.executeQuery("SELECT COUNT(*) FROM task");
            rs.next();
            System.out.println("deleted events=" + ev + " tasks=" + t + " idem=" + idem + " remaining=" + rs.getInt(1));
        }
    }
}
