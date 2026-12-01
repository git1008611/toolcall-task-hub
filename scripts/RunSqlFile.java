import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.sql.*;

/** 按 UTF-8 读取并执行 SQL 文件（避开单文件源码的编码问题：SQL 文本来自文件而非源码字面量）。 */
public class RunSqlFile {
    public static void main(String[] args) throws Exception {
        String sql = new String(Files.readAllBytes(Paths.get(args[0])), StandardCharsets.UTF_8);
        String url = "jdbc:mysql://127.0.0.1:13306/tcth?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai&characterEncoding=utf8";
        int ok = 0;
        try (Connection c = DriverManager.getConnection(url, "root", "root"); Statement s = c.createStatement()) {
            for (String raw : sql.split(";\\s*\\n|;\\s*$")) {
                String stmt = raw.trim();
                if (stmt.isEmpty() || stmt.startsWith("--")) continue;
                if (stmt.toUpperCase().startsWith("SET NAMES")) { s.execute(stmt); continue; }
                s.execute(stmt);
                ok++;
            }
            ResultSet rs = s.executeQuery("SELECT COUNT(*) FROM task");
            rs.next();
            System.out.println("executed=" + ok + " tasks=" + rs.getInt(1));
        }
    }
}
