-- Safety net for first-time Postgres volume initialization.
-- On existing volumes, the API startup hook also calls ensure_database_exists().
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_database WHERE datname = 'labnexus_server') THEN
        CREATE DATABASE labnexus_server OWNER labnexus_server;
    END IF;
END
$$;
