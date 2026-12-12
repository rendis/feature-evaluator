import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  buildPayload,
  createDraft,
  parseObjectJson,
  serializeSnapshot,
  shouldReplaceSecrets,
  slugifyName,
  validateDraft,
  type DraftState,
} from './auth-profile-builder-utils';

import type { AuthProfileTestResponse, TestAuthProfileRequest } from '@/api/authprofiles';
import type { AuthProfile } from '@/api/types';

import { ApiClientError } from '@/api/client';
import { useGlobalLoadingModal, useSubmissionLoadingModal } from '@/hooks/use-global-loading';
import { useUnsavedChanges } from '@/hooks/use-unsaved-changes';
import { getVisibleErrorMessage } from '@/lib/display-error';
import {
  useCreateAuthProfile,
  useDeleteAuthProfile,
  useTestAuthProfile,
  useUpdateAuthProfile,
} from '@/mutations/auth-profile-mutations';
import { authProfileQueries } from '@/queries/auth-profile-queries';
import { reloadEditDetail } from '@/queries/reload-edit-detail';

export function useProfileDraft(initialProfile?: AuthProfile) {
  const { t } = useTranslation('settings');
  const queryClient = useQueryClient();
  const [profile, setProfile] = useState(initialProfile);
  const [draft, setDraft] = useState(() => createDraft(initialProfile));
  const [savedSnapshot, setSavedSnapshot] = useState(() => serializeSnapshot(draft));
  const [hasConflict, setHasConflict] = useState(false);
  const [isReloading, setIsReloading] = useState(false);
  const isDirty = serializeSnapshot(draft) !== savedSnapshot;
  const derivedKey = profile?.key || slugifyName(draft.name);
  const { handleBack, UnsavedDialog, markClean } = useUnsavedChanges({
    isDirty,
    backTo: '/settings/auth-profiles',
    blockNavigation: true,
  });

  const applySavedProfile = (saved: AuthProfile, preserveTest: boolean) => {
    const nextDraft = createDraft(saved);
    markClean();
    setProfile(saved);
    setDraft((current) => (preserveTest ? { ...nextDraft, test: current.test } : nextDraft));
    setSavedSnapshot(serializeSnapshot(nextDraft));
  };

  const persistence = useProfilePersistence({
    profile,
    draft,
    derivedKey,
    onSaved: (saved) => applySavedProfile(saved, true),
    onDeleted: markClean,
    onConflict: () => setHasConflict(true),
  });

  const reload = async () => {
    if (!profile) return false;
    setIsReloading(true);
    try {
      const latest = await reloadEditDetail(queryClient, authProfileQueries.detail(profile.key));
      applySavedProfile(latest, false);
      setHasConflict(false);
      return true;
    } catch {
      toast.error(t('authProfiles.editConflict.reloadError'));
      return false;
    } finally {
      setIsReloading(false);
    }
  };

  useSubmissionLoadingModal(persistence.isPending, profile ? 'update' : 'create');
  useGlobalLoadingModal(isReloading, { title: t('authProfiles.editConflict.reloading') });

  return {
    ...persistence,
    draft,
    setDraft,
    profile,
    derivedKey,
    hasConflict,
    isDirty,
    isReloading,
    reload,
    handleBack,
    UnsavedDialog,
  };
}

interface ProfilePersistenceOptions {
  profile?: AuthProfile;
  draft: DraftState;
  derivedKey: string;
  onSaved: (profile: AuthProfile) => void;
  onDeleted: () => void;
  onConflict: () => void;
}

function useProfilePersistence({
  profile,
  draft,
  derivedKey,
  onSaved,
  onDeleted,
  onConflict,
}: ProfilePersistenceOptions) {
  const { t } = useTranslation('settings');
  const navigate = useNavigate();
  const createProfile = useCreateAuthProfile();
  const updateProfile = useUpdateAuthProfile();
  const deleteProfile = useDeleteAuthProfile();

  const onSuccess = (saved: AuthProfile) => {
    onSaved(saved);
    toast.success(t(profile ? 'authProfiles.updateSuccess' : 'authProfiles.createSuccess'));
    void navigate({ to: '/settings/auth-profiles/$key', params: { key: saved.key } });
  };

  const onError = (error: Error) => {
    if (
      profile &&
      error instanceof ApiClientError &&
      error.status === 409 &&
      error.messageKey === 'error.authProfileConflict'
    ) {
      onConflict();
      return;
    }
    toast.error(
      getVisibleErrorMessage(
        error,
        t(profile ? 'authProfiles.updateError' : 'authProfiles.createError'),
      ),
    );
  };

  const save = () => {
    const validationError = validateDraft(draft, t, profile?.hasSecret);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    const payload = buildPayload(draft, derivedKey);
    if (profile) {
      updateProfile.mutate(
        {
          key: profile.key,
          data: {
            ...payload,
            expectedId: profile.id,
            expectedVersion: profile.version,
            replaceSecret: shouldReplaceSecrets(draft),
          },
        },
        { onSuccess, onError },
      );
    } else {
      createProfile.mutate(payload, { onSuccess, onError });
    }
  };

  const handleDelete = () => {
    if (!profile) return;
    deleteProfile.mutate(profile.key, {
      onSuccess: () => {
        onDeleted();
        toast.success(t('authProfiles.deleteSuccess'));
        void navigate({ to: '/settings/auth-profiles' });
      },
      onError: () => toast.error(t('authProfiles.deleteError')),
    });
  };

  return {
    save,
    handleDelete,
    isDeleting: deleteProfile.isPending,
    isPending: createProfile.isPending || updateProfile.isPending,
  };
}

export function useProfileTest(draft: DraftState, derivedKey: string) {
  const { t } = useTranslation('settings');
  const testProfile = useTestAuthProfile();
  const [tested, setTested] = useState<{
    draft: DraftState;
    result: AuthProfileTestResponse;
  } | null>(null);

  const runTest = () => {
    // The test endpoint only has access to draft secrets.
    const validationError = validateDraft(draft, t);
    if (validationError) {
      toast.error(validationError);
      return;
    }

    let testRequest: TestAuthProfileRequest['testRequest'];
    try {
      testRequest = buildTestRequest(draft);
    } catch {
      toast.error(t('authProfiles.testInvalidRequest'));
      return;
    }

    const { key: _key, ...payload } = buildPayload(draft, derivedKey);
    testProfile.mutate(
      { ...payload, testRequest },
      {
        onSuccess: (result) => {
          setTested({ draft, result });
          if (!result.attempted) {
            toast.warning(t('authProfiles.testNotAttempted'));
          } else if (result.ok) {
            toast.success(t('authProfiles.testOk'));
          } else {
            toast.error(t('authProfiles.testRejected'));
          }
        },
        onError: (error) => {
          setTested(null);
          toast.error(getVisibleErrorMessage(error, t('authProfiles.testError')));
        },
      },
    );
  };

  return {
    runTest,
    testResult: tested?.draft === draft ? tested.result : null,
    isTesting: testProfile.isPending,
  };
}

function buildTestRequest(draft: DraftState): TestAuthProfileRequest['testRequest'] {
  if (draft.type === 'oidc_standard') {
    const token = draft.test.bearerToken.trim();
    return { headers: token ? { Authorization: `Bearer ${token}` } : {}, query: {}, body: {} };
  }

  return {
    headers: parseTestStringMap(draft.test.headers),
    query: parseTestStringMap(draft.test.query),
    body: parseObjectJson<unknown>(draft.test.body),
  };
}

function parseTestStringMap(input: string) {
  const values = parseObjectJson<string>(input);
  if (Object.values(values).some((value) => typeof value !== 'string')) {
    throw new Error('Test headers and query values must be strings');
  }
  return values;
}
