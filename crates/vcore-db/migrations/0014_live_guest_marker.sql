UPDATE cowork_threads
SET settings_json=json_set(CASE WHEN json_valid(settings_json) THEN settings_json ELSE '{}' END,'$.liveGuest',json('true'))
WHERE id IN (SELECT team FROM channel_links WHERE agent_only=0);
