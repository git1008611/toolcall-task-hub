import java.sql.*;

/** 临时排查/维护工具：执行一条 SQL 并打印结果。用法: java -cp <connector> scripts/DbShell.java "SQL" */
public class DbShell {
    public static void main(String[] args) throws Exception {
        String url = "jdbc:mysql://127.0.0.1:13306/tcth?useSSL=false&allowPublicKeyRetrieval=true&serverTimezone=Asia/Shanghai&characterEncoding=utf8";
        try (Connection c = DriverManager.getConnection(url, "root", "root"); Statement s = c.createStatement()) {
            for (String sql : args) {
                boolean hasRs = s.execute(sql);
                if (hasRs) {
                    ResultSet rs = s.getResultSet();
                    ResultSetMetaData md = rs.getMetaData();
                    while (rs.next()) {
                        StringBuilder sb = new StringBuilder();
                        for (int i = 1; i <= md.getColumnCount(); i++) sb.append(md.getColumnLabel(i)).append("=").append(rs.getString(i)).append(" ");
                        System.out.println(sb);
                    }
                } else {
                    System.out.println("rows=" + s.getUpdateCount());
                }
            }
        }
    }
}
