-- Made-up data for rehearse.sh and trial.sh, and nothing else: 20 accounts, about 10,000 mails.
-- No real address, name or text. \set mails before including it for another size.
\if :{?mails} \else \set mails 10000 \endif
\set ON_ERROR_STOP on
SET synchronous_commit = off;
SELECT setseed(0.42) \g /dev/null
CREATE TEMP TABLE word AS SELECT i, substr(md5('w' || i), 1, 3 + i % 8) AS w FROM generate_series(0, 2999) i;
CREATE TEMP TABLE phrase AS
  SELECT p AS i, string_agg(w, ' ') AS t
  FROM (SELECT p, (random() * 2999)::int AS wi FROM generate_series(0, 4999) p, generate_series(1, 9)) x
  JOIN word ON word.i = wi GROUP BY p;
CREATE UNIQUE INDEX ON phrase (i);
ANALYZE phrase;

INSERT INTO "User" (id, email, name, "updatedAt")
SELECT 'user-' || i, 'person' || i || '@example.test', 'Person ' || i, now() FROM generate_series(1, 20) i;

-- Half of all mail belongs to one account: the heaviest page is the one to measure.
CREATE TEMP TABLE mail AS
SELECT i, 'user-' || CASE WHEN i % 2 = 0 THEN 1 ELSE 2 + i % 19 END AS u,
       now()::timestamp - (i * interval '17 minutes') AS at
FROM generate_series(1, :mails) i;

INSERT INTO "EmailMessage" (id, "userId", "gmailId", "threadId", "from", "fromAddress", "to", subject,
  snippet, body, "htmlBody", labels, "isRead", "needsReply", category, "receivedAt", "updatedAt")
SELECT 'mail-' || m.i, m.u, 'g' || m.i, 't' || (m.i / 6), 'Sender ' || m.i % 400 || ' <s' || m.i % 400 || '@example.test>',
  's' || m.i % 400 || '@example.test', m.u || '@example.test', 'Subject ' || m.i || ' ' || left(b.t, 40),
  left(b.t, 150), b.t, '<html><body>' || h.t || '</body></html>', ARRAY['INBOX'], m.i % 3 > 0, m.i % 9 = 0,
  (ARRAY['billing','meeting','conversation','automated','other'])[1 + m.i % 5], m.at, m.at
FROM mail m
JOIN (SELECT x.i, string_agg(p.t, E'\n') t FROM (SELECT i, (random() * 4999)::int pi FROM mail, generate_series(1, 40)) x
      JOIN phrase p ON p.i = pi GROUP BY x.i) b ON b.i = m.i
JOIN (SELECT x.i, string_agg('<td style="padding:0 8px 0 8px;font-family:Arial">' || p.t || '</td>', '') t
      FROM (SELECT i, (random() * 4999)::int pi FROM mail, generate_series(1, 195)) x
      JOIN phrase p ON p.i = pi GROUP BY x.i) h ON h.i = m.i;

INSERT INTO "AttentionItem" (id, "userId", source, "sourceId", type, title, body, tier, "tierReason", "updatedAt")
SELECT gen_random_uuid(), u, 'EMAIL', 'mail-' || i, (enum_range(NULL::"AttentionType"))[1], 'Title ' || i, repeat('why ', 40),
  (ARRAY['QUEUE','INFO','SILENT','PUSH','MEETING','QUEUE','SILENT','INFO','SILENT','SILENT'])[1 + i % 10], 'made up', at FROM mail;

INSERT INTO "AttentionFacts" (id, "userId", source, "sourceId", "factsVersion", "factsSource", facts, "certainFields", signals, "evidenceCheck", "extractedAt", "updatedAt")
SELECT gen_random_uuid(), u, 'EMAIL', 'mail-' || i, '1', 'llm',
  jsonb_build_object('asks', CASE WHEN i % 4 = 0 THEN '["reply"]'::jsonb ELSE '[]'::jsonb END, 'addressedTo', 'me', 'risk', '[]'::jsonb, 'note', repeat('fact ', 80)),
  '{}', '{}', '{}', at, at FROM mail;

INSERT INTO "EmailAttachment" (id, "userId", "emailId", "gmailAttachmentId", "partKey", filename, "mimeType", "contentText")
SELECT gen_random_uuid(), m.u, 'mail-' || m.i, 'a' || m.i, '1', 'file' || m.i || '.pdf', 'application/pdf', (SELECT string_agg(t, ' ') FROM phrase WHERE phrase.i BETWEEN m.i % 4900 AND m.i % 4900 + 60)
FROM mail m WHERE i % 5 = 0;

INSERT INTO "Conversation" (id, "userId", "updatedAt") SELECT 'chat-' || i, 'user-' || 1 + i % 20, now() FROM generate_series(1, 100) i;
INSERT INTO "Message" (id, "conversationId", role, content)
SELECT 'msg-' || p.i, 'chat-' || 1 + p.i % 100, 'USER', p.t FROM phrase p;
