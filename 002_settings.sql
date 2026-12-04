ALTER TABLE telegram_settings ADD COLUMN IF NOT EXISTS announce_template TEXT DEFAULT E'🎬 New anime: {title}\n\n{description}';
ALTER TABLE telegram_settings ADD COLUMN IF NOT EXISTS episode_template TEXT DEFAULT E'📺 {title} - Episode {episode} is out!';
CREATE INDEX IF NOT EXISTS idx_ep_anime ON episodes(anime_id);
CREATE INDEX IF NOT EXISTS idx_adsess_user ON ad_sessions(user_id,episode_id);
