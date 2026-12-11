-- The default storage target pauses recording at its high watermark. Move a
-- default target still on upstream's 90/80 to Oneberry's 98/96, so a disk that
-- is meant to run nearly full keeps recording. Operator-chosen values stay.

-- migrate:up

UPDATE storage_targets
   SET high_watermark_pct = 98.0, low_watermark_pct = 96.0
 WHERE is_default = 1 AND high_watermark_pct = 90.0 AND low_watermark_pct = 80.0;

-- migrate:down

SELECT 1;
