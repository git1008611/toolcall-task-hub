import java.sql.*;

/** 评测前清场：种子只有 12 条（id 1-12），其余都是评测/联调产生的。
 *  只做 ASCII 条件匹配，避免源码编码问题。 */
public class CleanupEval {
    public static void main(String[] args) throws Exception {
        String url = "jdbc:mysql://127.0.0.1:13306/tcth?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai&characterEncoding=utf8";
        try (Connection c = DriverManager.getConnection(url, "root", "root"); Statement s = c.createStatement()) {
            s.executeUpdate("DELETE FROM task_event WHERE task_id > 12");
            int t = s.executeUpdate("DELETE FROM task WHERE id > 12");
            int idem = s.executeUpdate("DELETE FROM idem_record");
            ResultSet rs = s.executeQuery("SELECT COUNT(*) FROM task");
            rs.next();
            System.out.println("cleaned tasks=" + t + " idem=" + idem + " remaining=" + rs.getInt(1));
        }
    }
}
