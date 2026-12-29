-- Sample analytics script for sql_engine.py

CREATE TABLE teams (team_id INT, name TEXT, region TEXT);
INSERT INTO teams VALUES
  (1, 'Platform', 'us-east'),
  (2, 'Search', 'eu-west'),
  (3, 'ML', 'us-west'),
  (4, 'Security', 'eu-west');

CREATE TABLE services (svc_id INT, team_id INT, name TEXT, latency_ms FLOAT, tier TEXT);
INSERT INTO services VALUES
  (10, 1, 'auth-gateway', 14.2, 'critical'),
  (11, 1, 'billing-api', 48.5, 'critical'),
  (12, 2, 'query-router', 22.0, 'critical'),
  (13, 2, 'ranker-v2', 63.8, 'standard'),
  (14, 3, 'embed-worker', 110.4, 'standard'),
  (15, 3, 'feature-store', NULL, 'critical');

-- Show optimized physical plan with predicate pushdown & HashJoin
EXPLAIN
SELECT t.region, COUNT(*) AS service_count, ROUND(AVG(s.latency_ms), 2) AS avg_latency
FROM teams t
INNER JOIN services s ON t.team_id = s.team_id
WHERE s.latency_ms IS NOT NULL AND t.region LIKE 'us-%'
GROUP BY t.region
HAVING COUNT(*) >= 1
ORDER BY avg_latency DESC;

-- Execute the aggregation query
SELECT t.region, COUNT(*) AS service_count, ROUND(AVG(s.latency_ms), 2) AS avg_latency
FROM teams t
INNER JOIN services s ON t.team_id = s.team_id
WHERE s.latency_ms IS NOT NULL AND t.region LIKE 'us-%'
GROUP BY t.region
HAVING COUNT(*) >= 1
ORDER BY avg_latency DESC;

-- LEFT JOIN preserving teams without services
SELECT t.name AS team, COUNT(s.svc_id) AS owned_services
FROM teams t
LEFT JOIN services s ON t.team_id = s.team_id
GROUP BY t.name
ORDER BY owned_services DESC, team ASC;
