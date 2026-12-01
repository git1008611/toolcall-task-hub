SET NAMES utf8mb4;
-- 种子数据：3 用户（密码统一 123456）+ 12 任务（日期相对今天）
-- 任务显式指定 id 1-12：让「id > 12 = 非种子数据」成为可靠规则（评测/联调清场依赖它）
INSERT IGNORE INTO sys_user (id, username, password_hash, display_name, role) VALUES
 (1, 'zhangsan', '$2a$10$pmJMS9TrlcBFLHDPn2HHg.6pvpZGOo1ik0umm3o92XwAv.PbhiF7i', '张三', 'USER'),
 (2, 'lisi',     '$2a$10$pmJMS9TrlcBFLHDPn2HHg.6pvpZGOo1ik0umm3o92XwAv.PbhiF7i', '李四', 'USER'),
 (3, 'admin',    '$2a$10$pmJMS9TrlcBFLHDPn2HHg.6pvpZGOo1ik0umm3o92XwAv.PbhiF7i', '管理员', 'ADMIN');

INSERT IGNORE INTO user_preference (user_id, pref_key, pref_value) VALUES
 (1, 'urgent_means', 'HIGH'),
 (1, 'timezone', 'Asia/Shanghai');

DELETE FROM task;
INSERT INTO task (id, title, description, priority, status, assignee_id, creator_id, due_date) VALUES
 (1,  '完成接口文档',   '整理 /api/tasks 的契约',   'HIGH',   'TODO',        1, 1, DATE_ADD(CURDATE(), INTERVAL 1 DAY)),
 (2,  '整理周报数据',   '汇总本周工时',             'HIGH',   'TODO',        1, 1, DATE_ADD(CURDATE(), INTERVAL 3 DAY)),
 (3,  '修复登录超时',   'token 过期未跳转',         'HIGH',   'IN_PROGRESS', 2, 1, DATE_ADD(CURDATE(), INTERVAL 2 DAY)),
 (4,  '评审状态机实现', '重点看并发分支',           'MEDIUM', 'TODO',        3, 1, DATE_ADD(CURDATE(), INTERVAL 5 DAY)),
 (5,  '补充单元测试',   '覆盖状态迁移表',           'MEDIUM', 'IN_PROGRESS', 1, 1, DATE_ADD(CURDATE(), INTERVAL 4 DAY)),
 (6,  '梳理评测集',     '先出 20 条核心用例',       'HIGH',   'TODO',        1, 1, DATE_ADD(CURDATE(), INTERVAL 6 DAY)),
 (7,  '优化列表查询',   '加组合索引',               'LOW',    'TODO',        2, 1, DATE_ADD(CURDATE(), INTERVAL 7 DAY)),
 (8,  '更新 README',    '补设计取舍章节',           'LOW',    'DONE',        1, 1, DATE_SUB(CURDATE(), INTERVAL 1 DAY)),
 (9,  '部署演示环境',   'compose 一键起',           'MEDIUM', 'DONE',        2, 1, DATE_SUB(CURDATE(), INTERVAL 2 DAY)),
 (10, '旧版任务归档',   '历史遗留',                 'LOW',    'CLOSED',      1, 1, DATE_SUB(CURDATE(), INTERVAL 5 DAY)),
 (11, '取消的需求评审', '需求已变更',               'LOW',    'CANCELLED',   1, 1, DATE_SUB(CURDATE(), INTERVAL 3 DAY)),
 (12, '压测脚本',       '50 并发，只看状态机接口',  'MEDIUM', 'TODO',        3, 1, DATE_ADD(CURDATE(), INTERVAL 8 DAY));
