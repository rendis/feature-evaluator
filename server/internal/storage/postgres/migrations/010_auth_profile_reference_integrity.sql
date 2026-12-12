ALTER TABLE auth_profiles
    ADD CONSTRAINT auth_profiles_workspace_id_key UNIQUE (workspace_key, id);

ALTER TABLE features
    DROP CONSTRAINT features_auth_profile_id_fkey,
    ADD CONSTRAINT features_auth_profile_workspace_fkey
        FOREIGN KEY (workspace_key, auth_profile_id)
        REFERENCES auth_profiles (workspace_key, id) ON DELETE NO ACTION;

CREATE INDEX features_auth_profile_workspace_idx
    ON features (workspace_key, auth_profile_id) WHERE auth_profile_id IS NOT NULL;
