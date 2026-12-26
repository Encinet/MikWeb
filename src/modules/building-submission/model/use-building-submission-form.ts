'use client';

import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { authRequest } from '@/modules/auth/lib/auth-request';
import type { AuthAccount } from '@/modules/auth/model/auth-types';
import { useAuth } from '@/modules/auth/model/use-auth';
import {
  createBuildingSubmissionImageDrafts,
  releaseBuildingImagePreview,
  uploadBuildingSubmissionImageDrafts,
} from '@/modules/building-submission/lib/building-submission-images';
import { buildBuildingSubmissionDetails } from '@/modules/building-submission/lib/building-submission-payload';
import type {
  BuilderDraft,
  BuildingSubmissionImageDraft,
  BuildingSubmissionTagDraft,
} from '@/modules/building-submission/model/building-submission-form';
import {
  createInitialBuildingSubmissionForm,
  ensureSelfBuilder,
  greatestCommonDivisor,
  normalizeBuilderWeight,
} from '@/modules/building-submission/model/building-submission-form';
import {
  MAX_BUILDING_SUBMISSION_IMAGES,
  MAX_BUILDING_SUBMISSION_TAGS,
  MAX_PENDING_BUILDING_SUBMISSIONS,
} from '@/modules/building-submission/model/building-submission-limits';
import type {
  BuildingSubmissionListResponse,
  BuildingSubmissionSummary,
} from '@/modules/building-submission/model/building-submission-types';
import {
  isBuildingSubmissionCreateResponse,
  isBuildingSubmissionListResponse,
} from '@/modules/building-submission/model/building-submission-validation';
import { isPlayerIdentity } from '@/modules/player/model/player-validation';
import {
  fetchValidatedJson,
  writeFetchValidatedJsonBrowserCache,
} from '@/shared/api/fetch-validated-json';
import { hasTranslationKey } from '@/shared/i18n/has-translation-key';
import type { FeedbackMessage } from '@/shared/types/feedback';

type SubmissionFeedbackScope = 'form' | 'builders' | 'images' | 'tags' | 'history';

const SUBMISSIONS_CACHE_TTL_MS = 45_000;

export function useBuildingSubmissionForm() {
  const t = useTranslations('buildingSubmission');
  const { account, authenticated } = useAuth();
  const [feedback, setFeedback] = useState<
    Partial<Record<SubmissionFeedbackScope, FeedbackMessage | null>>
  >({});
  const showFeedback = useCallback(
    (scope: SubmissionFeedbackScope, value: FeedbackMessage | null) => {
      setFeedback((current) => ({ ...current, [scope]: value }));
    },
    [],
  );
  const [submissions, setSubmissions] = useState<BuildingSubmissionSummary[]>([]);
  const [isLoadingSubmissions, setIsLoadingSubmissions] = useState(false);
  const [operation, setOperation] = useState<'idle' | 'preparing-images' | 'submitting'>('idle');
  const isSubmitting = operation === 'submitting';
  const isUploading = operation !== 'idle';
  const [playerInput, setPlayerInput] = useState('');
  const [isResolvingPlayer, setIsResolvingPlayer] = useState(false);
  const [tags, setTags] = useState<BuildingSubmissionTagDraft[]>([]);
  const [tagDraft, setTagDraft] = useState<BuildingSubmissionTagDraft>({ zh: '', en: '' });
  const [draftImages, setDraftImages] = useState<BuildingSubmissionImageDraft[]>([]);
  const [builders, setBuilders] = useState<BuilderDraft[]>([]);
  const draftImagesRef = useRef<BuildingSubmissionImageDraft[]>([]);
  const pendingImages = useRef<AbortController | null>(null);
  const [form, setForm] = useState(() => createInitialBuildingSubmissionForm());

  const releaseDraftImages = useCallback(() => {
    for (const image of draftImagesRef.current) releaseBuildingImagePreview(image);
    draftImagesRef.current = [];
  }, []);

  const draftKey = useRef('');
  const historyRequest = useRef(0);
  const activeAccount = useRef<{ playerUuid?: string; signal: AbortSignal } | null>(null);
  const pendingSubmission = useRef<AbortController | null>(null);
  useEffect(() => {
    const lifetime = new AbortController();
    draftKey.current = '';
    activeAccount.current = { playerUuid: account?.playerUuid, signal: lifetime.signal };
    setIsLoadingSubmissions(false);
    setIsResolvingPlayer(false);
    setPlayerInput('');
    setSubmissions([]);
    setOperation('idle');
    setFeedback({});
    setForm(createInitialBuildingSubmissionForm(new Date().toISOString().slice(0, 10)));
    setTags([]);
    setTagDraft({ zh: '', en: '' });
    setBuilders((current) =>
      current.filter((builder) => builder.uuid === account?.playerUuid && builder.locked),
    );
    setDraftImages(draftImagesRef.current);
    return () => {
      lifetime.abort();
      activeAccount.current = null;
      pendingSubmission.current?.abort();
      pendingSubmission.current = null;
      pendingImages.current?.abort();
      pendingImages.current = null;
      releaseDraftImages();
    };
  }, [account?.playerUuid, releaseDraftImages]);

  const loadSubmissions = useCallback(
    async (options: { force?: boolean } = {}) => {
      const current = activeAccount.current;
      if (!current || current.playerUuid !== account?.playerUuid) return;
      if (!account) {
        setSubmissions([]);
        return;
      }
      const request = ++historyRequest.current;
      const isCurrent = () => !current.signal.aborted && request === historyRequest.current;
      showFeedback('history', null);
      setIsLoadingSubmissions(true);
      try {
        const result = await fetchValidatedJson({
          url: '/api/account/building-submissions/mine',
          request: { method: 'POST' },
          cache: 'no-store',
          validate: (value): value is BuildingSubmissionListResponse =>
            isBuildingSubmissionListResponse(value) && value.playerUuid === account.playerUuid,
          timeoutMs: 8000,
          browserCache: {
            force: options.force,
            key: buildingSubmissionsCacheKey(account.playerUuid),
            ttlMs: SUBMISSIONS_CACHE_TTL_MS,
          },
          fallbackErrorMessage: 'Failed to load building submissions',
        });
        if (!isCurrent()) return;
        if (result.status !== 'success') {
          throw new Error('load_failed');
        }
        setSubmissions(result.data.submissions);
      } catch {
        if (!isCurrent()) return;
        showFeedback('history', { message: t('states.loadFailed'), kind: 'error' });
      } finally {
        if (isCurrent()) setIsLoadingSubmissions(false);
      }
    },
    [account, showFeedback, t],
  );

  useEffect(() => {
    if (!account) {
      setBuilders([]);
      return;
    }
    setBuilders((current) => ensureSelfBuilder(current, account));
  }, [account]);

  useEffect(() => {
    if (!authenticated) {
      setSubmissions([]);
      return;
    }
    void loadSubmissions();
  }, [authenticated, loadSubmissions]);

  const pendingCount = useMemo(
    () => submissions.filter((submission) => submission.status === 'pending').length,
    [submissions],
  );
  const totalBuilderWeight = useMemo(
    () => builders.reduce((total, builder) => total + normalizeBuilderWeight(builder.weight), 0),
    [builders],
  );
  const canSubmit =
    authenticated && pendingCount < MAX_PENDING_BUILDING_SUBMISSIONS && !isUploading;

  const updateForm = (key: keyof typeof form, value: string) => {
    setForm((current) => ({ ...current, [key]: value }));
  };

  const resolvePlayer = async () => {
    const name = playerInput.trim();
    const currentAccount = activeAccount.current;
    if (
      !name ||
      isResolvingPlayer ||
      !currentAccount ||
      currentAccount.playerUuid !== account?.playerUuid
    )
      return;
    const { signal } = currentAccount;
    showFeedback('builders', null);
    setIsResolvingPlayer(true);
    try {
      const payload = await authRequest<{ player?: unknown }>('/api/account/players/resolve', {
        body: { name },
        signal,
      });
      if (signal.aborted) return;
      if (!isPlayerIdentity(payload.player)) {
        throw new Error('not_found');
      }
      const player = payload.player;
      setBuilders((current) => {
        if (current.some((builder) => builder.uuid === player.uuid)) {
          return current;
        }
        return [...current, { ...player, weight: 1 }];
      });
      setPlayerInput('');
    } catch {
      if (signal.aborted) return;
      showFeedback('builders', { message: t('states.playerNotFound'), kind: 'error' });
    } finally {
      if (!signal.aborted) setIsResolvingPlayer(false);
    }
  };

  const adjustBuilderWeight = (uuid: string, delta: number) => {
    setBuilders((current) =>
      current.map((builder) =>
        builder.uuid === uuid
          ? { ...builder, weight: normalizeBuilderWeight(builder.weight + delta) }
          : builder,
      ),
    );
  };

  const equalizeBuilderWeights = () => {
    setBuilders((current) => current.map((builder) => ({ ...builder, weight: 1 })));
  };

  const normalizeBuilderWeights = () => {
    setBuilders((current) => {
      const divisor = current.reduce(
        (currentGcd, builder) =>
          greatestCommonDivisor(currentGcd, normalizeBuilderWeight(builder.weight)),
        0,
      );
      if (divisor <= 1) return current;
      return current.map((builder) => ({
        ...builder,
        weight: normalizeBuilderWeight(builder.weight / divisor),
      }));
    });
  };

  const clearOptionalBuilders = () => {
    setBuilders((current) => current.filter((builder) => builder.uuid === account?.playerUuid));
  };

  const addTag = () => {
    const zh = tagDraft.zh.trim();
    const en = tagDraft.en.trim();
    if (!zh && !en) {
      showFeedback('tags', { message: t('states.tagRequired'), kind: 'error' });
      return;
    }
    if (tags.length >= MAX_BUILDING_SUBMISSION_TAGS) {
      showFeedback('tags', {
        message: t('states.tagLimit', { max: MAX_BUILDING_SUBMISSION_TAGS }),
        kind: 'error',
      });
      return;
    }
    setTags((current) => [...current, { zh, en }]);
    setTagDraft({ zh: '', en: '' });
    showFeedback('tags', null);
  };

  const handleImageFiles = async (files: FileList | null) => {
    const selected = Array.from(files ?? []);
    if (!selected.length || pendingImages.current || pendingSubmission.current) return;
    if (!account) {
      showFeedback('images', { message: t('states.required'), kind: 'error' });
      return;
    }
    if (draftImagesRef.current.length + selected.length > MAX_BUILDING_SUBMISSION_IMAGES) {
      showFeedback('images', { message: t('states.imageLimit'), kind: 'error' });
      return;
    }

    showFeedback('images', null);
    setOperation('preparing-images');
    const controller = new AbortController();
    pendingImages.current = controller;
    try {
      const drafts = await createBuildingSubmissionImageDrafts(
        selected,
        controller.signal,
        draftImagesRef.current,
      );
      if (controller.signal.aborted) {
        for (const draft of drafts) releaseBuildingImagePreview(draft);
        return;
      }
      draftImagesRef.current = [...draftImagesRef.current, ...drafts];
      setDraftImages(draftImagesRef.current);
    } catch (error) {
      if (controller.signal.aborted) return;
      let message = t('states.imageSelectFailed');
      if (error instanceof Error) {
        if (error.message === 'image_too_small') message = t('states.imageTooSmall');
        if (error.message === 'image_too_large') message = t('states.imageTooLarge');
      }
      showFeedback('images', { message, kind: 'error' });
    } finally {
      if (pendingImages.current === controller) {
        pendingImages.current = null;
        setOperation('idle');
      }
    }
  };

  const submit = async (event: React.SubmitEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || pendingImages.current || pendingSubmission.current) return;
    if (!account) {
      showFeedback('form', { message: t('states.required'), kind: 'error' });
      return;
    }

    const images = draftImagesRef.current;
    let details: ReturnType<typeof buildBuildingSubmissionDetails>;
    try {
      details = buildBuildingSubmissionDetails(form, builders, tags);
      if (!images.length) throw new Error('imagesRequired');
    } catch (error) {
      const key = error instanceof Error ? `states.${error.message}` : null;
      showFeedback('form', {
        message: hasTranslationKey(t, key) ? t(key) : t('states.invalid'),
        kind: 'error',
      });
      return;
    }

    const controller = new AbortController();
    pendingSubmission.current = controller;
    setOperation('submitting');
    showFeedback('form', { message: t('states.uploading'), kind: 'loading' });
    try {
      draftKey.current ||= crypto.randomUUID();
      const currentDraft = draftKey.current;
      const uploaded = await uploadBuildingSubmissionImageDrafts(
        images,
        account,
        currentDraft,
        controller.signal,
      );
      controller.signal.throwIfAborted();
      showFeedback('form', { message: t('states.submitting'), kind: 'loading' });
      const result = await authRequest<unknown>('/api/account/building-submissions', {
        signal: controller.signal,
        body: {
          draftKey: currentDraft,
          payload: { ...details, images: uploaded },
        },
      });
      controller.signal.throwIfAborted();
      if (!isBuildingSubmissionCreateResponse(result) || result.playerUuid !== account.playerUuid)
        throw new Error('invalid_response');
      historyRequest.current++;
      setIsLoadingSubmissions(false);
      setSubmissions((current) => {
        const next = current.some((submission) => submission.id === result.submission.id)
          ? current.map((submission) =>
              submission.id === result.submission.id ? result.submission : submission,
            )
          : [result.submission, ...current];
        writeFetchValidatedJsonBrowserCache<BuildingSubmissionListResponse>({
          data: { playerUuid: result.playerUuid, submissions: next },
          key: buildingSubmissionsCacheKey(account.playerUuid),
          ttlMs: SUBMISSIONS_CACHE_TTL_MS,
        });
        return next;
      });
      resetForm(account);
      showFeedback('form', { message: t('states.submitted'), kind: 'success' });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (error instanceof Error && error.message === 'draft_submitted') {
        showFeedback('form', { message: t('states.draftSubmitted'), kind: 'error' });
        await loadSubmissions({ force: true });
        return;
      }
      showFeedback('form', {
        message: t(submitErrorMessageKey(error)),
        kind: 'error',
      });
    } finally {
      if (pendingSubmission.current === controller) {
        pendingSubmission.current = null;
        setOperation('idle');
      }
    }
  };

  const resetForm = (currentAccount: AuthAccount | null) => {
    if (pendingImages.current) {
      pendingImages.current.abort();
      pendingImages.current = null;
      setOperation('idle');
    }
    draftKey.current = '';
    setFeedback((current) => ({ history: current.history }));
    setForm(createInitialBuildingSubmissionForm(new Date().toISOString().slice(0, 10)));
    setTags([]);
    setTagDraft({ zh: '', en: '' });
    releaseDraftImages();
    setDraftImages(draftImagesRef.current);
    setBuilders(currentAccount ? ensureSelfBuilder([], currentAccount) : []);
  };

  const removeDraftImage = (id: string) => {
    const target = draftImagesRef.current.find((image) => image.id === id);
    if (!target) return;
    releaseBuildingImagePreview(target);
    draftImagesRef.current = draftImagesRef.current.filter((image) => image.id !== id);
    setDraftImages(draftImagesRef.current);
  };

  return {
    feedback,
    account,
    submissions,
    isLoadingSubmissions,
    isSubmitting,
    isUploading,
    playerInput,
    setPlayerInput,
    isResolvingPlayer,
    tags,
    setTags,
    tagDraft,
    setTagDraft,
    draftImages,
    builders,
    setBuilders,
    form,
    pendingCount,
    totalBuilderWeight,
    canSubmit,
    updateForm,
    resolvePlayer,
    adjustBuilderWeight,
    equalizeBuilderWeights,
    normalizeBuilderWeights,
    clearOptionalBuilders,
    addTag,
    handleImageFiles,
    submit,
    resetForm,
    removeDraftImage,
    loadSubmissions,
  };
}

function submitErrorMessageKey(error: unknown) {
  if (!(error instanceof Error)) {
    return 'states.submitFailed';
  }
  if (error.message === 'pending_limit_reached') {
    return 'states.pendingLimit';
  }
  if (error.message === 'image_too_small') {
    return 'states.imageTooSmall';
  }
  if (
    error.message === 'upload_limit_reached' ||
    error.message === 'upload_in_progress' ||
    error.message === 'image_upload_busy'
  )
    return 'states.uploadLimited';
  if (error.message === 'upload_failed') {
    return 'states.uploadFailed';
  }
  return 'states.submitFailed';
}

function buildingSubmissionsCacheKey(playerUuid: string): string {
  return `account:building-submissions:${playerUuid}`;
}
