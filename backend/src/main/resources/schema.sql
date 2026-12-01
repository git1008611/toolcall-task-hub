-- ToolCall Task Hub · 7 张表（MySQL 8）
CREATE TABLE IF NOT EXISTS sys_user (
  id            BIGINT       PRIMARY KEY AUTO_INCREMENT,
  username      VARCHAR(64)  NOT NULL,
  password_hash VARCHAR(100) NOT NULL,
  display_name  VARCHAR(64)  NOT NULL,
  role          VARCHAR(16)  NOT NULL DEFAULT 'USER',
  status        TINYINT      NOT NULL DEFAULT 1,
  created_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS task (
  id          BIGINT       PRIMARY KEY AUTO_INCREMENT,
  title       VARCHAR(120) NOT NULL,
  description VARCHAR(2000) NULL,
  priority    VARCHAR(8)   NOT NULL DEFAULT 'MEDIUM',
  status      VARCHAR(16)  NOT NULL DEFAULT 'TODO',
  assignee_id BIGINT       NULL,
  creator_id  BIGINT       NOT NULL,
  due_date    DATE         NULL,
  version     INT          NOT NULL DEFAULT 0,
  closed_at   DATETIME     NULL,
  created_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at  DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  KEY idx_status_priority_due (status, priority, due_date),
  KEY idx_assignee (assignee_id),
  KEY idx_creator  (creator_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS task_event (
  id               BIGINT       PRIMARY KEY AUTO_INCREMENT,
  task_id          BIGINT       NOT NULL,
  event_type       VARCHAR(24)  NOT NULL,
  from_status      VARCHAR(16)  NULL,
  to_status        VARCHAR(16)  NULL,
  field_name       VARCHAR(32)  NULL,
  old_value        VARCHAR(255) NULL,
  new_value        VARCHAR(255) NULL,
  source           VARCHAR(8)   NOT NULL,
  operator_id      BIGINT       NOT NULL,
  agent_session_id VARCHAR(40)  NULL,
  agent_turn_id    VARCHAR(40)  NULL,
  tool_call_id     VARCHAR(64)  NULL,
  request_id       VARCHAR(40)  NULL,
  created_at       DATETIME(3)  NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_task (task_id, id),
  KEY idx_turn (agent_turn_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS user_preference (
  id         BIGINT       PRIMARY KEY AUTO_INCREMENT,
  user_id    BIGINT       NOT NULL,
  pref_key   VARCHAR(32)  NOT NULL,
  pref_value VARCHAR(255) NOT NULL,
  updated_at DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uk_user_key (user_id, pref_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS agent_turn (
  id                BIGINT        PRIMARY KEY AUTO_INCREMENT,
  turn_id           VARCHAR(40)   NOT NULL,
  session_id        VARCHAR(40)   NOT NULL,
  user_id           BIGINT        NOT NULL,
  user_input        VARCHAR(1000) NULL,
  model             VARCHAR(48)   NULL,
  iterations        INT           NOT NULL DEFAULT 0,
  tool_call_cnt     INT           NOT NULL DEFAULT 0,
  prompt_tokens     INT           NULL,
  completion_tokens INT           NULL,
  status            VARCHAR(16)   NOT NULL,
  error_code        VARCHAR(32)   NULL,
  latency_ms        INT           NULL,
  created_at        DATETIME(3)   NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uk_turn (turn_id),
  KEY idx_session (session_id, id),
  KEY idx_user_time (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS tool_call_log (
  id           BIGINT      PRIMARY KEY AUTO_INCREMENT,
  turn_id      VARCHAR(40) NOT NULL,
  seq          INT         NOT NULL,
  tool_name    VARCHAR(40) NOT NULL,
  tool_call_id VARCHAR(64) NULL,
  args_json    MEDIUMTEXT  NULL,
  result_json  MEDIUMTEXT  NULL,
  ok           TINYINT     NOT NULL,
  error_code   VARCHAR(32) NULL,
  retry_count  TINYINT     NOT NULL DEFAULT 0,
  idem_key     VARCHAR(80) NULL,
  latency_ms   INT         NULL,
  created_at   DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_turn (turn_id, seq),
  UNIQUE KEY uk_idem (idem_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS idem_record (
  idem_key      VARCHAR(80) PRIMARY KEY,
  scope         VARCHAR(32) NOT NULL,
  response_json JSON        NULL,
  status        VARCHAR(16) NOT NULL,
  created_at    DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_created (created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
