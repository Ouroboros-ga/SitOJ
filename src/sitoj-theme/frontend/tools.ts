import { showToast, triggerShake } from './sitoj-form-guard';
import {
    buildUnifiedPublishWizardUrl,
    computeEqualWeights,
    countNonEmptyLines,
    describeTeamWizardPreview,
    detectMixedScoringRules,
    generateRandomCode,
    suggestTeamId,
    summarizeWeightTotal,
    validateBridgeClientForm,
    validateGradeWeightInput,
    validateRosterCsvInput,
    validateRosterPasswordInput,
    validateTeamWizardFields,
} from './tools-core';

function setInlineError(input: HTMLElement | null, errEl: HTMLElement | null, msg: string, shouldShake = false) {
    if (!input || !errEl) return;
    if (msg) {
        input.setAttribute('aria-invalid', 'true');
        input.classList.add('sitoj-field-invalid');
        if (errEl.id) input.setAttribute('aria-describedby', errEl.id);
        errEl.textContent = msg;
        errEl.hidden = false;
        if (shouldShake) triggerShake(input);
    } else {
        input.setAttribute('aria-invalid', 'false');
        input.classList.remove('sitoj-field-invalid', 'sitoj-field-shake');
        errEl.textContent = '';
        errEl.hidden = true;
    }
}

async function copyTextWithFeedback(text: string, btn: HTMLButtonElement, okMsg: string) {
    if (!text) return;
    const prev = btn.textContent || '';
    const done = () => {
        btn.textContent = '已复制';
        showToast(okMsg, 'success');
        window.setTimeout(() => { btn.textContent = prev; }, 2000);
    };
    try {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            await navigator.clipboard.writeText(text);
            done();
            return;
        }
    } catch {
        // fallback below
    }
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    try {
        document.execCommand('copy');
        done();
    } catch {
        showToast('复制失败，请手动选中复制。', 'error');
    } finally {
        document.body.removeChild(ta);
    }
}

function bindCopyButtons(root: ParentNode) {
    root.querySelectorAll<HTMLButtonElement>('[data-copy-text],[data-copy-source]').forEach((btn) => {
        if (btn.dataset.copyBound) return;
        btn.dataset.copyBound = '1';
        btn.addEventListener('click', () => {
            const sourceSel = btn.dataset.copySource;
            let text = btn.dataset.copyText || '';
            if (sourceSel) {
                const target = document.querySelector<HTMLInputElement | HTMLTextAreaElement | HTMLElement>(sourceSel);
                if (target) {
                    text = 'value' in target ? String(target.value || '').trim() : String(target.textContent || '').trim();
                }
            }
            const label = btn.dataset.copyToast || '已复制到剪贴板';
            void copyTextWithFeedback(text, btn, label);
        });
    });
}

function initFacultyTeamSwitcher() {
    document.querySelectorAll<HTMLSelectElement>('[data-sj-faculty-switch]').forEach((select) => {
        if (select.dataset.bound) return;
        select.dataset.bound = '1';
        select.addEventListener('change', () => {
            const target = select.value;
            if (!target) return;
            try {
                const url = new URL(target, location.origin);
                if (url.origin === location.origin) location.assign(url.href);
            } catch {
                // ignore invalid url
            }
        });
    });
}

function initTeamSettingsPage(root: HTMLElement) {
    bindCopyButtons(root);

    // Tab 1: 基础信息与入队交互
    const basicForm = root.querySelector<HTMLFormElement>('[data-sj-basic-form]');
    if (basicForm) {
        const shareMode = basicForm.querySelector<HTMLSelectElement>('[data-share-mode]');
        const shareCustomWrap = basicForm.querySelector<HTMLElement>('[data-share-custom-wrap]');
        const joinMethod = basicForm.querySelector<HTMLSelectElement>('[data-join-method]');
        const joinCodeWrap = basicForm.querySelector<HTMLElement>('[data-join-code-wrap]');
        const joinCodeInput = basicForm.querySelector<HTMLInputElement>('[data-join-code-input]');
        const genJoinBtn = basicForm.querySelector<HTMLButtonElement>('[data-gen-join-code]');
        const joinExtras = Array.from(basicForm.querySelectorAll<HTMLElement>('[data-join-extra]'));
        const basicError = basicForm.querySelector<HTMLElement>('[data-basic-error]');

        const syncBasic = () => {
            if (shareCustomWrap && shareMode) {
                shareCustomWrap.hidden = shareMode.value !== 'custom';
            }
            const method = Number(joinMethod?.value || '0');
            if (joinCodeWrap) joinCodeWrap.hidden = method !== 2;
            joinExtras.forEach((el) => { el.hidden = method === 0; });
            if (method === 2 && joinCodeInput && !joinCodeInput.value.trim()) {
                joinCodeInput.value = generateRandomCode(8);
            }
        };

        shareMode?.addEventListener('change', syncBasic);
        joinMethod?.addEventListener('change', syncBasic);
        genJoinBtn?.addEventListener('click', () => {
            if (!joinCodeInput) return;
            joinCodeInput.value = generateRandomCode(8);
            joinCodeInput.focus();
        });
        basicForm.addEventListener('submit', (ev) => {
            const nameInput = basicForm.elements.namedItem('name') as HTMLInputElement | null;
            const method = Number(joinMethod?.value || '0');
            let err = '';
            if (!nameInput?.value.trim()) err = '请填写团队名称。';
            else if (method === 2 && !/^[a-zA-Z0-9]{4,64}$/.test((joinCodeInput?.value || '').trim())) {
                err = '邀请码仅支持 4~64 位英文字母和数字。';
            }
            if (basicError) {
                basicError.textContent = err;
                basicError.hidden = !err;
            }
            if (err) ev.preventDefault();
        });
        syncBasic();
    }

    // Tab 3: 新建分组表单（按学号/姓名筛选初始成员，要求至少勾选 1 名初始成员）
    const createGroupForm = root.querySelector<HTMLFormElement>('[data-group-create-form]');
    if (createGroupForm) {
        const filterInput = createGroupForm.querySelector<HTMLInputElement>('[data-group-member-filter]');
        const countEl = createGroupForm.querySelector<HTMLElement>('[data-group-selected-count]');
        const errEl = createGroupForm.querySelector<HTMLElement>('[data-group-create-error]');
        const opts = Array.from(createGroupForm.querySelectorAll<HTMLElement>('[data-member-search]'));
        const updateCreateCount = () => {
            const checked = createGroupForm.querySelectorAll<HTMLInputElement>('input[name="uids"]:checked').length;
            if (countEl) countEl.textContent = `已选 ${checked} 人`;
            if (checked > 0 && errEl) {
                errEl.hidden = true;
                errEl.textContent = '';
            }
        };
        filterInput?.addEventListener('input', () => {
            const term = filterInput.value.trim().toLowerCase();
            for (const opt of opts) {
                const text = opt.dataset.memberSearch || '';
                opt.hidden = Boolean(term) && !text.includes(term);
            }
        });
        createGroupForm.addEventListener('change', updateCreateCount);
        createGroupForm.addEventListener('submit', (ev) => {
            const nameInput = createGroupForm.elements.namedItem('groupName') as HTMLInputElement | null;
            const checked = createGroupForm.querySelectorAll<HTMLInputElement>('input[name="uids"]:checked').length;
            let err = '';
            if (!nameInput?.value.trim()) err = '请填写分组名称。';
            else if (checked === 0) err = '新建分组请至少选择 1 名初始成员。';
            if (errEl) {
                errEl.textContent = err;
                errEl.hidden = !err;
            }
            if (err) {
                ev.preventDefault();
                if (!nameInput?.value.trim()) nameInput?.focus();
            }
        });
        updateCreateCount();
    }

    // Tab 3: 分组管理（展开/收起、按学号姓名搜索成员、重命名切换、清空确认）
    root.querySelectorAll<HTMLElement>('[data-group-card]').forEach((card) => {
        const editor = card.querySelector<HTMLFormElement>('[data-group-members-form]');
        const renameForm = card.querySelector<HTMLFormElement>('[data-group-rename-form]');
        const toggleEditorBtn = card.querySelector<HTMLButtonElement>('[data-toggle-group-editor]');
        const cancelEditorBtn = card.querySelector<HTMLButtonElement>('[data-cancel-group-editor]');
        const toggleRenameBtn = card.querySelector<HTMLButtonElement>('[data-toggle-group-rename]');
        const cancelRenameBtn = card.querySelector<HTMLButtonElement>('[data-cancel-group-rename]');
        const filterInput = card.querySelector<HTMLInputElement>('[data-group-member-filter]');
        const countEl = card.querySelector<HTMLElement>('[data-group-selected-count]');

        toggleEditorBtn?.addEventListener('click', () => {
            if (!editor) return;
            editor.hidden = !editor.hidden;
            if (!editor.hidden) filterInput?.focus();
        });
        cancelEditorBtn?.addEventListener('click', () => {
            if (editor) editor.hidden = true;
        });
        toggleRenameBtn?.addEventListener('click', () => {
            if (!renameForm) return;
            renameForm.hidden = !renameForm.hidden;
            if (!renameForm.hidden) renameForm.querySelector<HTMLInputElement>('input[name="newGroupName"]')?.focus();
        });
        cancelRenameBtn?.addEventListener('click', () => {
            if (renameForm) renameForm.hidden = true;
        });

        if (editor) {
            const opts = Array.from(editor.querySelectorAll<HTMLElement>('[data-member-search]'));
            const updateCount = () => {
                if (!countEl) return;
                const checked = editor.querySelectorAll<HTMLInputElement>('input[name="uids"]:checked').length;
                countEl.textContent = `已选 ${checked} 人`;
            };
            filterInput?.addEventListener('input', () => {
                const term = filterInput.value.trim().toLowerCase();
                for (const opt of opts) {
                    const text = opt.dataset.memberSearch || '';
                    opt.hidden = Boolean(term) && !text.includes(term);
                }
            });
            editor.addEventListener('change', updateCount);
            editor.addEventListener('submit', (ev) => {
                const checked = editor.querySelectorAll<HTMLInputElement>('input[name="uids"]:checked').length;
                const groupName = card.dataset.groupName || '';
                if (checked === 0 && !confirm(`已取消分组「${groupName}」的全部成员，保存后将同步移除该空分组，确认继续？`)) {
                    ev.preventDefault();
                }
            });
            updateCount();
        }
    });
}

function initRosterSyncTool(root: HTMLElement) {
    const form = root.querySelector<HTMLFormElement>('#sitoj-roster-form');
    const dropzone = root.querySelector<HTMLElement>('#sitoj-dropzone');
    const fileInput = root.querySelector<HTMLInputElement>('#sitoj-csv-file');
    const textarea = root.querySelector<HTMLTextAreaElement>('#sitoj-csv-input');
    const pwdInput = root.querySelector<HTMLInputElement>('#sitoj-default-password');
    const hint = root.querySelector<HTMLElement>('#sitoj-file-hint');
    const csvError = root.querySelector<HTMLElement>('#sitoj-csv-error');
    const pwdError = root.querySelector<HTMLElement>('#sitoj-pwd-error');
    const preview = root.querySelector<HTMLElement>('#sitoj-roster-preview');
    const executeBtn = form?.querySelector<HTMLButtonElement>('button[value="execute"]') ?? null;
    const refreshHint = root.querySelector<HTMLElement>('#sitoj-refresh-preview');

    let csvTouched = false;
    let pwdTouched = false;
    let isSubmitting = false;

    const invalidatePreview = () => {
        if (!preview) return;
        preview.hidden = true;
        if (executeBtn) executeBtn.disabled = true;
        if (refreshHint) refreshHint.hidden = false;
    };

    form?.addEventListener('input', invalidatePreview);

    const loadFile = (file?: File) => {
        if (!file || !textarea) return;
        const reader = new FileReader();
        reader.onload = (ev) => {
            const text = typeof ev.target?.result === 'string' ? ev.target.result : '';
            if (!text.trim()) {
                if (hint) hint.textContent = '所选文件为空，请重新选择有效的 UTF-8 CSV 文件。';
                setInlineError(textarea, csvError, '所选文件内容为空。', true);
                return;
            }
            invalidatePreview();
            textarea.value = text;
            csvTouched = true;
            const msg = validateRosterCsvInput(text);
            setInlineError(textarea, csvError, msg, Boolean(msg));
            if (!msg && hint) {
                hint.textContent = `已加载文件：${file.name}（共 ${countNonEmptyLines(text)} 行非空数据，请点击“预览花名册”检查）`;
            }
        };
        reader.readAsText(file, 'UTF-8');
    };

    textarea?.addEventListener('blur', () => {
        csvTouched = true;
        setInlineError(textarea, csvError, validateRosterCsvInput(textarea.value));
    });
    textarea?.addEventListener('input', () => {
        if (csvTouched && textarea.getAttribute('aria-invalid') === 'true') {
            setInlineError(textarea, csvError, validateRosterCsvInput(textarea.value));
        }
    });

    pwdInput?.addEventListener('blur', () => {
        pwdTouched = true;
        setInlineError(pwdInput, pwdError, validateRosterPasswordInput(pwdInput.value));
    });
    pwdInput?.addEventListener('input', () => {
        if (pwdTouched && pwdInput.getAttribute('aria-invalid') === 'true') {
            setInlineError(pwdInput, pwdError, validateRosterPasswordInput(pwdInput.value));
        }
    });

    form?.addEventListener('submit', (ev) => {
        if (isSubmitting) {
            ev.preventDefault();
            return;
        }
        csvTouched = true;
        pwdTouched = true;
        const cMsg = validateRosterCsvInput(textarea?.value || '');
        const pMsg = validateRosterPasswordInput(pwdInput?.value || '');
        setInlineError(textarea, csvError, cMsg, Boolean(cMsg));
        setInlineError(pwdInput, pwdError, pMsg, Boolean(pMsg));
        if (cMsg || pMsg) {
            ev.preventDefault();
            if (cMsg) textarea?.focus();
            else pwdInput?.focus();
            return;
        }
        isSubmitting = true;
    });

    // 防止浏览器后退命中 bfcache 时防重入标志永久锁死表单提交
    window.addEventListener('pageshow', () => {
        isSubmitting = false;
    });

    if (dropzone && fileInput) {
        dropzone.addEventListener('click', (ev) => {
            if (ev.target !== fileInput) fileInput.click();
        });
        dropzone.addEventListener('keydown', (ev) => {
            if (ev.key !== 'Enter' && ev.key !== ' ') return;
            ev.preventDefault();
            fileInput.click();
        });
        dropzone.addEventListener('dragover', (ev) => {
            ev.preventDefault();
            dropzone.classList.add('is-dragover');
        });
        dropzone.addEventListener('dragleave', () => dropzone.classList.remove('is-dragover'));
        dropzone.addEventListener('drop', (ev) => {
            ev.preventDefault();
            dropzone.classList.remove('is-dragover');
            loadFile(ev.dataTransfer?.files?.[0]);
        });
        fileInput.addEventListener('change', () => loadFile(fileInput.files?.[0]));
    }

    const downloadCredsBtn = root.querySelector<HTMLButtonElement>('#sitoj-download-creds');
    const credsArea = root.querySelector<HTMLTextAreaElement>('#sitoj-creds-csv');
    if (downloadCredsBtn && credsArea) {
        downloadCredsBtn.addEventListener('click', () => {
            const blob = new Blob([credsArea.value], { type: 'text/csv;charset=utf-8;' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'sitoj-created-accounts.csv';
            document.body.appendChild(a);
            a.click();
            document.body.removeChild(a);
            URL.revokeObjectURL(url);
        });
    }
}

function initGradeExportTool(root: HTMLElement) {
    const form = root.querySelector<HTMLFormElement>('#sitoj-grade-form');
    if (!form) return;

    const cbs = Array.from(form.querySelectorAll<HTMLInputElement>('.sitoj-contest-cb'));
    const countEl = root.querySelector<HTMLElement>('#sitoj-selected-count');
    const weightSumEl = root.querySelector<HTMLElement>('#sitoj-weight-sum');
    const mixedBanner = root.querySelector<HTMLElement>('#sitoj-mixed-rule-warning');
    const mixedTitle = root.querySelector<HTMLElement>('[data-mixed-title]');
    const mixedDetail = root.querySelector<HTMLElement>('[data-mixed-detail]');
    const mixedTip = root.querySelector<HTMLElement>('[data-mixed-tip]');
    const tableWrap = root.querySelector<HTMLElement>('#sitoj-grade-table-wrap');
    const selectionErr = root.querySelector<HTMLElement>('#sitoj-grade-selection-error');
    const btnHw = root.querySelector<HTMLButtonElement>('#sitoj-select-homework');
    const btnAll = root.querySelector<HTMLButtonElement>('#sitoj-select-all');
    const btnNone = root.querySelector<HTMLButtonElement>('#sitoj-select-none');
    const btnEqual = root.querySelector<HTMLButtonElement>('#sitoj-equal-weights');

    const getWeightInput = (tid: string) =>
        form.querySelector<HTMLInputElement>(`.sitoj-weight-input[data-tid="${tid}"]`);
    const getWeightError = (tid: string) =>
        form.querySelector<HTMLElement>(`.sitoj-weight-error[data-for-tid="${tid}"]`);

    const syncState = () => {
        const checked = cbs.filter((cb) => cb.checked);
        if (countEl) countEl.textContent = `已选择 ${checked.length} 场`;
        if (checked.length > 0) setInlineError(tableWrap, selectionErr, '');

        const weights = checked.map((cb) => {
            const val = Number((getWeightInput(cb.value)?.value || '').trim());
            return Number.isFinite(val) && val >= 0 ? val : 0;
        });
        const sum = summarizeWeightTotal(weights);
        if (weightSumEl) {
            weightSumEl.textContent = checked.length
                ? `权重总和：${sum.label}${sum.isUnity ? '（合计 100%）' : ''}`
                : '权重总和：0.00';
            weightSumEl.classList.toggle('is-unity', checked.length > 0 && sum.isUnity);
        }

        if (btnEqual) btnEqual.disabled = checked.length === 0;

        const mixed = detectMixedScoringRules(checked.map((cb) => ({
            title: cb.dataset.title || '',
            rule: cb.dataset.rule || 'oi',
        })));
        if (mixedBanner) {
            mixedBanner.hidden = !mixed.hasMixedRules;
            if (mixed.hasMixedRules) {
                if (mixedTitle) mixedTitle.textContent = mixed.warningTitle;
                if (mixedDetail) mixedDetail.textContent = mixed.warningDetail;
                if (mixedTip) mixedTip.textContent = mixed.conversionTip;
            }
        }
    };

    cbs.forEach((cb) => {
        cb.addEventListener('change', () => {
            if (!cb.checked) setInlineError(getWeightInput(cb.value), getWeightError(cb.value), '');
            syncState();
        });
    });

    form.querySelectorAll<HTMLInputElement>('.sitoj-weight-input').forEach((input) => {
        const tid = input.dataset.tid || '';
        input.addEventListener('blur', () => {
            const cb = form.querySelector<HTMLInputElement>(`.sitoj-contest-cb[value="${tid}"]`);
            if (cb?.checked) setInlineError(input, getWeightError(tid), validateGradeWeightInput(input.value));
            syncState();
        });
        input.addEventListener('input', () => {
            if (input.getAttribute('aria-invalid') === 'true') {
                setInlineError(input, getWeightError(tid), validateGradeWeightInput(input.value));
            }
            syncState();
        });
    });

    btnHw?.addEventListener('click', () => {
        cbs.forEach((cb) => {
            cb.checked = cb.dataset.rule === 'homework';
            if (!cb.checked) setInlineError(getWeightInput(cb.value), getWeightError(cb.value), '');
        });
        syncState();
    });
    btnAll?.addEventListener('click', () => {
        cbs.forEach((cb) => { cb.checked = true; });
        syncState();
    });
    btnNone?.addEventListener('click', () => {
        cbs.forEach((cb) => {
            cb.checked = false;
            setInlineError(getWeightInput(cb.value), getWeightError(cb.value), '');
        });
        syncState();
    });
    btnEqual?.addEventListener('click', () => {
        const checked = cbs.filter((cb) => cb.checked);
        const eq = computeEqualWeights(checked.length);
        checked.forEach((cb, i) => {
            const input = getWeightInput(cb.value);
            if (input) {
                input.value = String(eq[i]);
                setInlineError(input, getWeightError(cb.value), '');
            }
        });
        syncState();
    });

    form.addEventListener('submit', (ev) => {
        const checked = cbs.filter((cb) => cb.checked);
        if (checked.length === 0) {
            ev.preventDefault();
            setInlineError(tableWrap, selectionErr, '请至少勾选一场作业或比赛。', true);
            cbs[0]?.focus();
            return;
        }
        setInlineError(tableWrap, selectionErr, '');
        let firstBad: HTMLInputElement | null = null;
        for (const cb of checked) {
            const input = getWeightInput(cb.value);
            const msg = validateGradeWeightInput(input?.value || '');
            setInlineError(input, getWeightError(cb.value), msg, Boolean(msg));
            if (msg && !firstBad) firstBad = input;
        }
        if (firstBad) {
            ev.preventDefault();
            firstBad.focus();
        }
    });

    syncState();
}

function initTeamWizardTool(root: HTMLElement) {
    bindCopyButtons(root);

    const form = root.querySelector<HTMLFormElement>('#sitoj-team-wizard-form');
    if (!form) return;

    const nameInput = root.querySelector<HTMLInputElement>('#sitoj-team-name');
    const idInput = root.querySelector<HTMLInputElement>('#sitoj-team-id');
    const genIdBtn = root.querySelector<HTMLButtonElement>('#sitoj-gen-team-id');
    const radios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="preset"]'));
    const presetCards = Array.from(form.querySelectorAll<HTMLElement>('.sj-preset-card'));
    const inviteCb = root.querySelector<HTMLInputElement>('#sitoj-enable-invite');
    const inviteWrap = root.querySelector<HTMLElement>('#sitoj-invite-code-wrap');
    const inviteInput = root.querySelector<HTMLInputElement>('#sitoj-invite-code');
    const genInviteBtn = root.querySelector<HTMLButtonElement>('#sitoj-gen-invite-code');
    const shareWrap = root.querySelector<HTMLElement>('#sitoj-public-share-wrap');
    const allowShareCb = root.querySelector<HTMLInputElement>('#sitoj-allow-share');

    const pvVis = root.querySelector<HTMLElement>('#sitoj-preview-visibility');
    const pvRoles = root.querySelector<HTMLElement>('#sitoj-preview-roles');
    const pvJoin = root.querySelector<HTMLElement>('#sitoj-preview-join');
    const pvShare = root.querySelector<HTMLElement>('#sitoj-preview-share');

    const nameErr = root.querySelector<HTMLElement>('#sitoj-name-error');
    const idErr = root.querySelector<HTMLElement>('#sitoj-id-error');
    const inviteErr = root.querySelector<HTMLElement>('#sitoj-invite-error');

    const getPreset = () => radios.find((r) => r.checked)?.value || 'course';

    const syncPreview = () => {
        const preset = getPreset();
        presetCards.forEach((card) => {
            const radio = card.querySelector<HTMLInputElement>('input[type="radio"]');
            card.classList.toggle('is-selected', Boolean(radio?.checked));
        });
        const inviteOn = Boolean(inviteCb?.checked);
        if (inviteWrap) inviteWrap.hidden = !inviteOn;
        if (shareWrap) shareWrap.hidden = preset !== 'public';

        const desc = describeTeamWizardPreview({
            preset,
            enableInviteCode: inviteOn,
            allowExternalShare: Boolean(allowShareCb?.checked),
        });
        if (pvVis) pvVis.textContent = desc.visibility;
        if (pvRoles) pvRoles.textContent = desc.roles;
        if (pvJoin) pvJoin.textContent = desc.join;
        if (pvShare) pvShare.textContent = desc.share;
    };

    const runFieldValidation = (only?: 'name' | 'domainId' | 'inviteCode', shake = false) => {
        const res = validateTeamWizardFields({
            name: nameInput?.value || '',
            domainId: idInput?.value || '',
            enableInviteCode: Boolean(inviteCb?.checked),
            inviteCode: inviteInput?.value || '',
        });
        if (!only || only === 'name') setInlineError(nameInput, nameErr, res.name, shake && Boolean(res.name));
        if (!only || only === 'domainId') setInlineError(idInput, idErr, res.domainId, shake && Boolean(res.domainId));
        if (!only || only === 'inviteCode') setInlineError(inviteInput, inviteErr, res.inviteCode, shake && Boolean(res.inviteCode));
        return res;
    };

    radios.forEach((r) => {
        r.addEventListener('change', () => {
            if (inviteCb) inviteCb.checked = r.value === 'course';
            syncPreview();
        });
    });
    inviteCb?.addEventListener('change', () => {
        if (!inviteCb.checked) setInlineError(inviteInput, inviteErr, '');
        syncPreview();
    });
    allowShareCb?.addEventListener('change', syncPreview);

    genIdBtn?.addEventListener('click', () => {
        if (!idInput) return;
        const suffix = generateRandomCode(4, 'abcdefghjkmnpqrstuvwxyz23456789');
        idInput.value = suggestTeamId(nameInput?.value || '', new Date().getFullYear(), suffix);
        setInlineError(idInput, idErr, '');
        idInput.focus();
    });
    genInviteBtn?.addEventListener('click', () => {
        if (!inviteInput) return;
        inviteInput.value = generateRandomCode(8);
        setInlineError(inviteInput, inviteErr, '');
    });

    nameInput?.addEventListener('blur', () => runFieldValidation('name'));
    nameInput?.addEventListener('input', () => {
        if (nameInput.getAttribute('aria-invalid') === 'true') runFieldValidation('name');
    });
    idInput?.addEventListener('blur', () => runFieldValidation('domainId'));
    idInput?.addEventListener('input', () => {
        if (idInput.getAttribute('aria-invalid') === 'true') runFieldValidation('domainId');
    });
    inviteInput?.addEventListener('blur', () => runFieldValidation('inviteCode'));
    inviteInput?.addEventListener('input', () => {
        if (inviteInput.getAttribute('aria-invalid') === 'true') runFieldValidation('inviteCode');
    });

    form.addEventListener('submit', (ev) => {
        const res = runFieldValidation(undefined, true);
        if (res.name || res.domainId || res.inviteCode) {
            ev.preventDefault();
            if (res.name) nameInput?.focus();
            else if (res.domainId) idInput?.focus();
            else inviteInput?.focus();
        }
    });

    syncPreview();
}

function initTrainingBridgeTool(root: HTMLElement) {
    const form = root.querySelector<HTMLFormElement>('#sitoj-bridge-form');
    if (!form) return;

    const cbs = Array.from(form.querySelectorAll<HTMLInputElement>('.sitoj-bridge-cb'));
    const chapterToggles = Array.from(form.querySelectorAll<HTMLInputElement>('.sitoj-chapter-toggle'));
    const countEl = root.querySelector<HTMLElement>('#sitoj-bridge-selected-count');
    const selectionWrap = root.querySelector<HTMLElement>('#sitoj-bridge-selection-wrap');
    const selectionErr = root.querySelector<HTMLElement>('#sitoj-bridge-selection-error');
    const btnAll = root.querySelector<HTMLButtonElement>('#sitoj-bridge-all');
    const btnInvert = root.querySelector<HTMLButtonElement>('#sitoj-bridge-invert');
    const btnNone = root.querySelector<HTMLButtonElement>('#sitoj-bridge-none');

    const typeRadios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="targetType"]'));
    const segOptions = Array.from(form.querySelectorAll<HTMLElement>('.sj-segmented__option'));
    const selectTargetTypeHidden = root.querySelector<HTMLInputElement>('#sitoj-select-target-type');
    const targetSel = root.querySelector<HTMLSelectElement>('#sitoj-bridge-target');
    const crossHint = root.querySelector<HTMLElement>('#sitoj-cross-domain-hint');
    const crossDesc = root.querySelector<HTMLElement>('#sitoj-cross-domain-desc');
    const groupsDatalist = root.querySelector<HTMLDataListElement>('#sitoj-bridge-groups');

    const contestOnlyEls = Array.from(form.querySelectorAll<HTMLElement>('[data-bridge-only="contest"]'));
    const homeworkOnlyEls = Array.from(form.querySelectorAll<HTMLElement>('[data-bridge-only="homework"]'));
    const extDaysInput = form.querySelector<HTMLInputElement>('[name="extensionDays"]');
    const penaltyWrap = form.querySelector<HTMLElement>('[data-bridge-late-fraction]');
    const hideScopeSel = form.querySelector<HTMLSelectElement>('#sitoj-bridge-hide-scope');
    const autoHideCb = form.querySelector<HTMLInputElement>('#sitoj-bridge-autohide');

    const titleInput = root.querySelector<HTMLInputElement>('#sitoj-bridge-title');
    const titleErr = root.querySelector<HTMLElement>('#sitoj-bridge-title-error');
    const beginInput = root.querySelector<HTMLInputElement>('#sitoj-bridge-begin');
    const endInput = root.querySelector<HTMLInputElement>('#sitoj-bridge-end');
    const durInput = root.querySelector<HTMLInputElement>('#sitoj-bridge-duration');
    const submitBtn = root.querySelector<HTMLButtonElement>('#sitoj-bridge-submit-btn');
    const wizardBtn = root.querySelector<HTMLButtonElement>('#sitoj-bridge-native-btn');
    const dialog = root.querySelector<HTMLDialogElement>('#sj-transfer-preview');

    const sourceDomain = form.dataset.sourceDomain || '';
    let groupsByDomain: Record<string, string[]> = {};
    try {
        groupsByDomain = JSON.parse(form.dataset.groupsByDomain || '{}');
    } catch {
        groupsByDomain = {};
    }

    const getTargetType = (): 'homework' | 'contest' =>
        typeRadios.find((r) => r.checked)?.value === 'homework' ? 'homework' : 'contest';

    const isCrossDomain = () => {
        const opt = targetSel?.options[targetSel.selectedIndex];
        return Boolean(opt && opt.dataset.isCurrent !== '1');
    };

    const syncGroupSuggestions = () => {
        if (!groupsDatalist || !targetSel) return;
        const list = groupsByDomain[targetSel.value] || [];
        groupsDatalist.replaceChildren();
        for (const name of list) {
            const opt = document.createElement('option');
            opt.value = name;
            groupsDatalist.append(opt);
        }
    };

    const updateCounts = () => {
        const checked = cbs.filter((c) => c.checked);
        const checkedRefs = checked.filter((c) => c.dataset.hasRef === '1').length;
        if (countEl) countEl.textContent = String(checked.length);
        if (checked.length > 0) setInlineError(selectionWrap, selectionErr, '');

        chapterToggles.forEach((ct) => {
            const idx = ct.dataset.chapterIndex;
            const peers = cbs.filter((c) => c.dataset.chapterIndex === idx);
            const chChecked = peers.filter((c) => c.checked).length;
            ct.checked = peers.length > 0 && chChecked === peers.length;
            ct.indeterminate = chChecked > 0 && chChecked < peers.length;
        });

        if (crossHint && crossDesc) {
            const cross = isCrossDomain();
            crossHint.hidden = !cross;
            if (cross) {
                crossDesc.textContent = checkedRefs > 0
                    ? `已选题目中包含 ${checkedRefs} 道外部引用题，后端将自动溯源原始来源团队并校验引用权限。`
                    : '系统将先复用目标团队中已有的同源题，仅对缺失题目发起引用，并按下方防泄题选项处理。';
            }
        }
    };

    const syncType = () => {
        const isHomework = getTargetType() === 'homework';
        segOptions.forEach((opt) => {
            const radio = opt.querySelector<HTMLInputElement>('input[type="radio"]');
            opt.classList.toggle('is-selected', Boolean(radio?.checked));
        });
        if (selectTargetTypeHidden) selectTargetTypeHidden.value = isHomework ? 'homework' : 'contest';

        contestOnlyEls.forEach((el) => {
            el.hidden = isHomework;
            el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select').forEach((f) => { f.disabled = isHomework; });
        });
        homeworkOnlyEls.forEach((el) => {
            el.hidden = !isHomework;
            el.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input,select').forEach((f) => { f.disabled = !isHomework; });
        });
        if (penaltyWrap && extDaysInput) {
            const hidePenalty = !isHomework || !(Number(extDaysInput.value) > 0);
            penaltyWrap.hidden = hidePenalty;
            penaltyWrap.querySelectorAll<HTMLSelectElement>('select').forEach((f) => { f.disabled = hidePenalty; });
        }
        if (hideScopeSel && autoHideCb) {
            const noHide = hideScopeSel.value === 'none';
            autoHideCb.disabled = noHide;
            if (noHide) autoHideCb.checked = false;
        }
        if (submitBtn) submitBtn.textContent = isHomework ? '预览并发布作业' : '预览并发布比赛';
        syncGroupSuggestions();
        updateCounts();
    };

    chapterToggles.forEach((ct) => {
        ct.addEventListener('change', () => {
            const idx = ct.dataset.chapterIndex;
            cbs.forEach((c) => { if (c.dataset.chapterIndex === idx) c.checked = ct.checked; });
            updateCounts();
        });
    });

    cbs.forEach((c) => c.addEventListener('change', updateCounts));
    btnAll?.addEventListener('click', () => { cbs.forEach((c) => { c.checked = true; }); updateCounts(); });
    btnInvert?.addEventListener('click', () => { cbs.forEach((c) => { c.checked = !c.checked; }); updateCounts(); });
    btnNone?.addEventListener('click', () => { cbs.forEach((c) => { c.checked = false; }); updateCounts(); });
    typeRadios.forEach((r) => r.addEventListener('change', syncType));
    targetSel?.addEventListener('change', syncType);
    extDaysInput?.addEventListener('input', syncType);
    hideScopeSel?.addEventListener('change', syncType);

    wizardBtn?.addEventListener('click', () => {
        const pids = cbs.filter((c) => c.checked).map((c) => c.value);
        if (!pids.length) {
            setInlineError(selectionWrap, selectionErr, '请至少选择一道题。', true);
            return;
        }
        const url = buildUnifiedPublishWizardUrl({
            sourceDomainId: sourceDomain,
            targetDomainId: targetSel?.value || sourceDomain,
            targetType: getTargetType(),
            selectedDocIds: pids,
            title: titleInput?.value || '',
        });
        location.assign(url);
    });

    titleInput?.addEventListener('input', () => {
        if (titleInput.value.trim()) setInlineError(titleInput, titleErr, '');
    });

    form.addEventListener('submit', (ev) => {
        const checked = cbs.filter((c) => c.checked);
        const targetType = getTargetType();
        const err = validateBridgeClientForm({
            selectedCount: checked.length,
            title: titleInput?.value || '',
            targetType,
            beginAt: beginInput?.value || '',
            endAt: endInput?.value || '',
            durationHours: durInput?.value || '',
        });
        if (err) {
            ev.preventDefault();
            if (err.field === 'selection') {
                setInlineError(selectionWrap, selectionErr, err.message, true);
                cbs[0]?.focus();
            } else if (err.field === 'title') {
                setInlineError(titleInput, titleErr, err.message, true);
                titleInput?.focus();
            } else {
                showToast(err.message, 'error');
                if (err.field === 'beginAt') beginInput?.focus();
                else if (err.field === 'endAt') endInput?.focus();
                else durInput?.focus();
            }
            return;
        }

        if (!dialog) return;
        ev.preventDefault();
        const data = new FormData(form);
        const homework = targetType === 'homework';
        const targetOpt = targetSel?.options[targetSel.selectedIndex];
        const kind = homework ? '作业' : '比赛';
        const hideScope = String(data.get('hideScope') || 'imported_only');
        const hideSummary = hideScope === 'none'
            ? '不隐藏题目，保持目标团队题库原有可见范围。'
            : hideScope === 'imported_only'
                ? '仅隐藏本次新引入的外部题目，不影响源题库及目标团队已有公开题。'
                : '隐藏本场全部题目（含目标团队已有题）。';

        const lines = [
            `${targetOpt?.textContent?.trim() || ''} · ${data.get('title')}`,
            `题目（${checked.length} 道）：${checked.map((c) => c.dataset.pid).join('、')}`,
            `开始时间：${String(data.get('beginAt') || '').replace('T', ' ')}`,
            homework
                ? `作业截止时间：${String(data.get('endAt') || '').replace('T', ' ')}` + (Number(data.get('extensionDays')) > 0 ? `（允许补交 ${data.get('extensionDays')} 天）` : '（不允许补交）')
                : `比赛时长：${data.get('durationHours')} 小时` + (Number(data.get('lockMinutes')) > 0 ? `（结束前 ${data.get('lockMinutes')} 分钟封榜）` : ''),
            data.get('assign') ? `分配范围：${data.get('assign')}` : '分配范围：全部成员',
            hideSummary,
        ];
        dialog.querySelector('h2')!.textContent = `预览${kind}`;
        dialog.querySelector('.sj-summary')!.textContent = lines.join('\n');
        const approve = dialog.querySelector<HTMLButtonElement>('[data-approve]')!;
        approve.textContent = `发布${kind}`;
        approve.disabled = false;
        approve.onclick = () => {
            approve.disabled = true;
            HTMLFormElement.prototype.submit.call(form);
        };
        dialog.querySelector<HTMLButtonElement>('[data-cancel]')!.onclick = () => dialog.close();
        dialog.showModal();
    });

    syncType();
}

export function initTools() {
    initFacultyTeamSwitcher();
    document.querySelectorAll<HTMLElement>('[data-sj-tool]').forEach((el) => {
        if (el.dataset.toolBound) return;
        el.dataset.toolBound = '1';
        const kind = el.dataset.sjTool;
        if (kind === 'team-settings') initTeamSettingsPage(el);
        else if (kind === 'roster-sync') initRosterSyncTool(el);
        else if (kind === 'grade-export') initGradeExportTool(el);
        else if (kind === 'team-wizard') initTeamWizardTool(el);
        else if (kind === 'training-bridge') initTrainingBridgeTool(el);
    });
}
