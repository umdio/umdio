-- The schema mirrors the Postgres tables the Ruby app used, with SQLite types.
--
-- JSON columns hold compact JSON text (JSON.stringify output) with object
-- keys in the order Postgres jsonb printed them: shortest key first, then
-- bytewise. The Worker copies this text into responses without parsing it.
--
-- Floats are stored at full precision. The Worker rounds them to 15
-- significant digits on output, which is how Postgres 11 printed them.
--
-- On the free plan every index entry counts as a row written, so each index
-- here is one that a handler's query plan needs.

CREATE TABLE courses (
  pid INTEGER PRIMARY KEY,
  course_id TEXT,
  semester INTEGER,
  name TEXT,
  dept_id TEXT,
  department TEXT,
  credits TEXT,
  description TEXT,
  grading_method TEXT,
  gen_ed TEXT,
  core TEXT,
  relationships TEXT,
  UNIQUE (course_id, semester)
);

-- Every v1 and v0 courses request checks the semester exists, and the course
-- lists filter on semester and usually dept_id, ordered by course_id. Without
-- the second index a course list with no dept_id sorts the whole semester
-- (about 10,000 rows) to return one page.
CREATE INDEX courses_semester_dept_id_course_id ON courses (semester, dept_id, course_id);
CREATE INDEX courses_semester_course_id ON courses (semester, course_id);

-- section_id is the Postgres id. It's the default sort order of the section
-- lists and the key that meetings and professors_sections point at.
CREATE TABLE sections (
  section_id INTEGER PRIMARY KEY,
  section_id_str TEXT,
  course_id TEXT,
  semester INTEGER,
  number TEXT,
  seats TEXT,
  open_seats TEXT,
  waitlist TEXT,
  UNIQUE (section_id_str, course_id, semester)
);

-- Sections of a course, and professors filtered by course_id (with no semester).
CREATE INDEX sections_course_id_semester ON sections (course_id, semester);
-- Section lists filtered by semester alone, in section_id order.
CREATE INDEX sections_semester ON sections (semester);

CREATE TABLE meetings (
  meeting_key INTEGER PRIMARY KEY,
  section_key INTEGER,
  days TEXT,
  room TEXT,
  building TEXT,
  classtype TEXT,
  start_time TEXT,
  end_time TEXT,
  start_seconds INTEGER,
  end_seconds INTEGER
);

CREATE INDEX meetings_section_key ON meetings (section_key);

CREATE TABLE professors (
  professor_id INTEGER PRIMARY KEY,
  name TEXT UNIQUE
);

CREATE TABLE professors_sections (
  professor_id INTEGER NOT NULL,
  section_id INTEGER NOT NULL,
  PRIMARY KEY (professor_id, section_id)
) WITHOUT ROWID;

-- Instructors of a section.
CREATE INDEX professors_sections_section_id ON professors_sections (section_id);

-- The bus, map and majors tables are returned whole, in the order Postgres
-- stored the rows, which isn't pid order. So pid is a plain column and the
-- lists are ordered by rowid, which is insertion order. A writer adding rows
-- assigns pid itself (max(pid) + 1, as the Postgres sequence did).

CREATE TABLE routes (
  pid INTEGER NOT NULL,
  route_id TEXT UNIQUE,
  title TEXT,
  lat_max REAL,
  lat_min REAL,
  long_max REAL,
  long_min REAL,
  stops TEXT,
  directions TEXT,
  paths TEXT
);

CREATE TABLE stops (
  pid INTEGER NOT NULL,
  stop_id TEXT UNIQUE,
  title TEXT,
  long REAL,
  lat REAL
);

CREATE TABLE schedules (
  route TEXT,
  days TEXT,
  direction TEXT,
  schedule_class TEXT,
  stops TEXT,
  trips TEXT
);

CREATE TABLE buildings (
  pid INTEGER NOT NULL,
  name TEXT,
  code TEXT,
  id TEXT,
  long REAL,
  lat REAL
);

CREATE TABLE majors (
  pid INTEGER NOT NULL,
  major_id TEXT,
  name TEXT,
  college TEXT,
  url TEXT
);

-- X-Total-Count on the paginated routes is the row count of the whole table
-- (courses, sections or professors), not of the filtered results. Counting
-- on each request would read every row, so the counts are kept here. Anything
-- that inserts or deletes rows in those tables runs this afterwards:
--
--   INSERT OR REPLACE INTO table_counts (name, n) VALUES
--     ('courses', (SELECT count(*) FROM courses)),
--     ('sections', (SELECT count(*) FROM sections)),
--     ('professors', (SELECT count(*) FROM professors));
CREATE TABLE table_counts (
  name TEXT PRIMARY KEY,
  n INTEGER NOT NULL
);

INSERT INTO table_counts (name, n) VALUES ('courses', 0), ('sections', 0), ('professors', 0);
