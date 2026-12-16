import { supabase } from "../supabaseClient.js";
import { getCurrentProfile, requireAuth } from "./auth.js";
import { createCaptchaController } from "./captcha.js";
import { escapeHTML, setMessage } from "./utils.js";

const state = {
  films: [],
  series: [],
  seasons: [],
  episodes: [],
  profiles: [],
  mediaOutlets: []
};

const accessState = {
  session: null,
  userId: null,
  isAdmin: false,
  managedMediaIds: new Set()
};
const SUPABASE_PAGE_SIZE = 1000;
let adminResetCaptchaControllerPromise = null;
const searchableSelectState = new Map();
const SEARCHABLE_ADMIN_SELECT_IDS = [
  "media-id",
  "media-admin-profile-id",
  "membership-media-id",
  "membership-profile-id",
  "film-id",
  "series-id",
  "season-series-id",
  "season-id",
  "episode-season-id",
  "episode-id",
  "episode-bulk-season-id"
];

function getAdminResetCaptchaController() {
  if (!adminResetCaptchaControllerPromise) {
    adminResetCaptchaControllerPromise = createCaptchaController({
      containerSelector: "#admin-reset-captcha",
      messageSelector: "#admin-users-message"
    });
  }

  return adminResetCaptchaControllerPromise;
}

async function fetchPagedRows(buildQuery) {
  const rows = [];
  let from = 0;

  while (true) {
    const to = from + SUPABASE_PAGE_SIZE - 1;
    const { data, error } = await buildQuery(from, to);
    if (error) throw error;

    const chunk = data || [];
    rows.push(...chunk);
    if (chunk.length < SUPABASE_PAGE_SIZE) break;
    from += SUPABASE_PAGE_SIZE;
  }

  return rows;
}

async function fetchAllRows(table, columns, orderBy = "id", ascending = true) {
  return fetchPagedRows((from, to) =>
    supabase
      .from(table)
      .select(columns)
      .order(orderBy, { ascending })
      .range(from, to)
  );
}

function getSelectOptionRecords(selectEl) {
  return Array.from(selectEl.options).map((option) => ({
    value: option.value,
    label: option.textContent || "",
    disabled: option.disabled
  }));
}

function normalizeSearchText(value) {
  return String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function getSelectedOptionLabel(selectId) {
  const selectEl = document.querySelector(`#${selectId}`);
  const controller = searchableSelectState.get(selectId);
  if (!selectEl || !controller) return "";

  const current = (controller.allOptions || []).find((option) => option.value === (selectEl.value || ""));
  return current ? current.label : "";
}

function renderSearchableSelectResults(selectId, query) {
  const controller = searchableSelectState.get(selectId);
  if (!controller) return;

  const normalizedQuery = normalizeSearchText(query);
  const allOptions = controller.allOptions || [];
  const matches = !normalizedQuery
    ? allOptions
    : allOptions.filter((option) => normalizeSearchText(option.label).includes(normalizedQuery));

  if (!matches.length) {
    controller.resultsEl.hidden = true;
    controller.resultsEl.innerHTML = "";
    if (controller.emptyState) controller.emptyState.hidden = !normalizedQuery || !allOptions.length;
    return;
  }

  if (controller.emptyState) controller.emptyState.hidden = true;

  controller.resultsEl.innerHTML = matches
    .map(
      (option) => `
        <li>
          <button type="button" class="admin-searchable-select-result" data-value="${escapeHTML(option.value)}">
            ${escapeHTML(option.label)}
          </button>
        </li>
      `
    )
    .join("");
  controller.resultsEl.hidden = false;
}

function syncSearchableSelect(selectId) {
  const selectEl = document.querySelector(`#${selectId}`);
  const controller = searchableSelectState.get(selectId);
  if (!selectEl || !controller) return;

  controller.allOptions = getSelectOptionRecords(selectEl);

  const hasNonEmptyChoice = controller.allOptions.some((option) => option.value !== "");
  if (controller.input) {
    controller.input.disabled = !hasNonEmptyChoice;
    controller.input.placeholder = hasNonEmptyChoice ? "Tape pour rechercher..." : "Aucune option disponible";
    if (document.activeElement !== controller.input) {
      controller.input.value = getSelectedOptionLabel(selectId);
    }
  }

  if (controller.resultsEl && !controller.resultsEl.hidden) {
    renderSearchableSelectResults(selectId, controller.input?.value || "");
  }
}

function initSearchableSelect(selectId) {
  const selectEl = document.querySelector(`#${selectId}`);
  if (!selectEl || searchableSelectState.has(selectId)) return;

  const wrapper = document.createElement("div");
  wrapper.className = "admin-searchable-select";

  const input = document.createElement("input");
  input.type = "search";
  input.className = "admin-searchable-select-input";
  input.placeholder = "Tape pour rechercher...";
  input.setAttribute("autocomplete", "off");
  input.setAttribute("spellcheck", "false");
  input.setAttribute("aria-label", "Rechercher dans la liste");

  const resultsEl = document.createElement("ul");
  resultsEl.className = "admin-searchable-select-results";
  resultsEl.hidden = true;

  const emptyState = document.createElement("small");
  emptyState.className = "admin-searchable-select-empty film-meta";
  emptyState.textContent = "Aucun résultat pour cette recherche.";
  emptyState.hidden = true;

  selectEl.parentNode.insertBefore(wrapper, selectEl);
  wrapper.appendChild(input);
  wrapper.appendChild(resultsEl);
  wrapper.appendChild(emptyState);
  wrapper.appendChild(selectEl);
  selectEl.classList.add("sr-only");

  searchableSelectState.set(selectId, {
    input,
    resultsEl,
    emptyState,
    allOptions: []
  });

  input.addEventListener("focus", () => {
    input.select();
    renderSearchableSelectResults(selectId, "");
  });

  input.addEventListener("input", () => {
    renderSearchableSelectResults(selectId, input.value);
  });

  input.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    resultsEl.hidden = true;
    emptyState.hidden = true;
    input.value = getSelectedOptionLabel(selectId);
  });

  input.addEventListener("blur", () => {
    resultsEl.hidden = true;
    emptyState.hidden = true;
    input.value = getSelectedOptionLabel(selectId);
  });

  resultsEl.addEventListener("mousedown", (event) => {
    event.preventDefault();
  });

  resultsEl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-value]");
    if (!button) return;

    selectEl.value = button.dataset.value;
    selectEl.dispatchEvent(new Event("change", { bubbles: true }));

    resultsEl.hidden = true;
    emptyState.hidden = true;
    input.value = getSelectedOptionLabel(selectId);
  });

  selectEl.addEventListener("change", () => {
    input.value = getSelectedOptionLabel(selectId);
  });

  document.addEventListener("click", (event) => {
    if (wrapper.contains(event.target)) return;
    resultsEl.hidden = true;
    emptyState.hidden = true;
  });

  syncSearchableSelect(selectId);
}

function initSearchableAdminSelects() {
  SEARCHABLE_ADMIN_SELECT_IDS.forEach((selectId) => {
    initSearchableSelect(selectId);
    syncSearchableSelect(selectId);
  });
}

function bindCreationTabs() {
  const tabButtons = Array.from(document.querySelectorAll("[data-tab-target]"));
  const panels = Array.from(document.querySelectorAll("[data-tab-panel]"));
  if (!tabButtons.length || !panels.length) return;

  const activate = (target) => {
    tabButtons.forEach((button) => {
      const isActive = button.dataset.tabTarget === target;
      button.classList.toggle("is-active", isActive);
      button.setAttribute("aria-selected", isActive ? "true" : "false");
    });

    panels.forEach((panel) => {
      panel.classList.toggle("is-active", panel.dataset.tabPanel === target);
    });
  };

  tabButtons.forEach((button) => {
    button.addEventListener("click", () => {
      activate(button.dataset.tabTarget || "film");
    });
  });

  const defaultTab = tabButtons.find((button) => button.classList.contains("is-active"))?.dataset.tabTarget || "film";
  activate(defaultTab);
}

function setAdminSectionsVisibility(isAdmin) {
  document.querySelectorAll("[data-admin-section='true']").forEach((section) => {
    section.style.display = isAdmin ? "" : "none";
  });
}

function getEditableMediaRows() {
  if (accessState.isAdmin) return state.mediaOutlets;
  return state.mediaOutlets.filter((media) => accessState.managedMediaIds.has(media.id));
}

function canEditMedia(mediaId) {
  if (!mediaId) return false;
  if (accessState.isAdmin) return true;
  return accessState.managedMediaIds.has(mediaId);
}

function renderMediaAvatarPreview(url) {
  const previewEl = document.querySelector("#media-avatar-preview");
  if (!previewEl) return;

  const safeURL = String(url || "").trim();
  if (!safeURL) {
    previewEl.innerHTML = "Pas d'image.";
    return;
  }

  previewEl.innerHTML = `<img src="${escapeHTML(safeURL)}" alt="Image du média" class="avatar media-avatar" />`;
}

function sanitizeFilename(value) {
  return String(value || "media-image")
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

async function uploadMediaAvatar(file) {
  const extension = (file.name.split(".").pop() || "jpg").toLowerCase();
  const baseName = sanitizeFilename(file.name.replace(/\.[^.]+$/, "")) || "media-image";
  const objectPath = `${accessState.userId}/${Date.now()}-${baseName}.${extension}`;

  const { error: uploadError } = await supabase.storage.from("media-avatars").upload(objectPath, file, {
    upsert: true,
    cacheControl: "3600",
    contentType: file.type || undefined
  });
  if (uploadError) throw uploadError;

  const { data } = supabase.storage.from("media-avatars").getPublicUrl(objectPath);
  return data?.publicUrl || null;
}

function updateMediaSubmitButton(mediaId) {
  const submitButton = document.querySelector("#media-submit-button");
  if (!submitButton) return;
  submitButton.textContent = mediaId ? "Mettre à jour le média" : "Créer le média";
}

function fillMediaForm(mediaId) {
  const media = state.mediaOutlets.find((item) => item.id === mediaId);

  if (!media) {
    document.querySelector("#media-name").value = "";
    document.querySelector("#media-twitter-url").value = "";
    document.querySelector("#media-instagram-url").value = "";
    document.querySelector("#media-youtube-url").value = "";
    document.querySelector("#media-tiktok-url").value = "";
    document.querySelector("#media-website-url").value = "";
    document.querySelector("#media-avatar-url").value = "";
    document.querySelector("#media-description").value = "";
    document.querySelector("#media-avatar-file").value = "";
    if (accessState.isAdmin) {
      document.querySelector("#media-admin-profile-id").value = "";
      syncSearchableSelect("media-admin-profile-id");
    }
    renderMediaAvatarPreview("");
    updateMediaSubmitButton("");
    return;
  }

  document.querySelector("#media-name").value = media.name || "";
  document.querySelector("#media-twitter-url").value = media.twitter_url || "";
  document.querySelector("#media-instagram-url").value = media.instagram_url || "";
  document.querySelector("#media-youtube-url").value = media.youtube_url || "";
  document.querySelector("#media-tiktok-url").value = media.tiktok_url || "";
  document.querySelector("#media-website-url").value = media.website_url || "";
  document.querySelector("#media-avatar-url").value = media.avatar_url || "";
  document.querySelector("#media-description").value = media.description || "";
  document.querySelector("#media-avatar-file").value = "";
  if (accessState.isAdmin) {
    document.querySelector("#media-admin-profile-id").value = media.admin_profile_id || "";
    syncSearchableSelect("media-admin-profile-id");
  }
  renderMediaAvatarPreview(media.avatar_url || "");
  updateMediaSubmitButton(media.id);
}

function renderMediaEditorOptions(preferredMediaId = "") {
  const mediaSelectEl = document.querySelector("#media-id");
  const editableRows = getEditableMediaRows();

  if (!editableRows.length && !accessState.isAdmin) {
    mediaSelectEl.innerHTML = `<option value="">Aucun média géré</option>`;
    syncSearchableSelect("media-id");
    fillMediaForm("");
    return;
  }

  const options = [];
  if (accessState.isAdmin) {
    options.push(`<option value="">Nouveau média</option>`);
  }

  editableRows.forEach((media) => {
    options.push(`<option value="${media.id}">${escapeHTML(media.name)}</option>`);
  });

  mediaSelectEl.innerHTML = options.join("");

  const hasPreferred = preferredMediaId && editableRows.some((media) => media.id === preferredMediaId);
  const selectedId = hasPreferred
    ? preferredMediaId
    : accessState.isAdmin
      ? ""
      : (editableRows[0]?.id || "");
  mediaSelectEl.value = selectedId;
  syncSearchableSelect("media-id");
  fillMediaForm(selectedId);
}

function renderMembershipMediaOptions() {
  const mediaSelectEl = document.querySelector("#membership-media-id");
  if (!mediaSelectEl) return;

  const previousValue = mediaSelectEl.value || "";
  const scopedMediaRows = accessState.isAdmin ? state.mediaOutlets : getEditableMediaRows();
  if (!scopedMediaRows.length) {
    mediaSelectEl.innerHTML = `<option value="">Aucun média</option>`;
    syncSearchableSelect("membership-media-id");
    return;
  }

  mediaSelectEl.innerHTML = scopedMediaRows
    .map((media) => `<option value="${media.id}">${escapeHTML(media.name)}</option>`)
    .join("");

  const nextValue = scopedMediaRows.some((media) => media.id === previousValue)
    ? previousValue
    : scopedMediaRows[0].id;
  mediaSelectEl.value = nextValue;
  syncSearchableSelect("membership-media-id");
}

function renderProfileOptions() {
  const adminSelectEl = document.querySelector("#media-admin-profile-id");
  if (adminSelectEl) {
    adminSelectEl.innerHTML = [
      `<option value="">Aucun gestionnaire pour le moment</option>`,
      ...state.profiles.map((user) => `<option value="${user.id}">${escapeHTML(user.username)}</option>`)
    ].join("");
    syncSearchableSelect("media-admin-profile-id");
  }

  const membershipProfileEl = document.querySelector("#membership-profile-id");
  if (membershipProfileEl) {
    membershipProfileEl.innerHTML = state.profiles
      .map((user) => `<option value="${user.id}">${escapeHTML(user.username)}</option>`)
      .join("");
    syncSearchableSelect("membership-profile-id");
  }
}

function renderManagedRequests(rows) {
  const body = document.querySelector("#managed-media-requests-body");
  if (!body) return;

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="4">Aucune demande en attente.</td></tr>`;
    return;
  }

  body.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td>${escapeHTML(row.mediaName)}</td>
          <td>${escapeHTML(row.profileName)}</td>
          <td>${escapeHTML(row.status)}</td>
          <td>
            <div class="inline-actions">
              <button type="button" data-action="approve-media-membership" data-id="${row.id}">Approuver</button>
              <button type="button" class="ghost-button" data-action="reject-media-membership" data-id="${row.id}">Refuser</button>
            </div>
          </td>
        </tr>
      `
    )
    .join("");
}

function renderManagedMembers(rows) {
  const body = document.querySelector("#managed-media-members-body");
  if (!body) return;

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="2">Aucun membre rattaché.</td></tr>`;
    return;
  }

  body.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td>${escapeHTML(row.profileName)}</td>
          <td class="actions-cell">
            <button
              type="button"
              class="icon-circle-btn delete small"
              data-action="remove-media-member"
              data-membership-id="${row.membershipId}"
              data-media-id="${row.mediaId}"
              data-profile-name="${escapeHTML(row.profileName)}"
              title="Supprimer ${escapeHTML(row.profileName)}"
              aria-label="Supprimer ${escapeHTML(row.profileName)}"
            >
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </td>
        </tr>
      `
    )
    .join("");
}

async function loadManagedMediaMembers() {
  const mediaId = document.querySelector("#membership-media-id")?.value || "";
  if (!mediaId) {
    renderManagedMembers([]);
    return;
  }

  if (!canEditMedia(mediaId)) {
    renderManagedMembers([]);
    return;
  }

  const profileById = new Map(state.profiles.map((profile) => [profile.id, profile.username]));
  const data = await fetchPagedRows((from, to) =>
    supabase
      .from("profile_media_memberships")
      .select("id, profile_id, media_id")
      .eq("media_id", mediaId)
      .eq("status", "approved")
      .order("decided_at", { ascending: false, nullsFirst: false })
      .range(from, to)
  );

  const rows = (data || [])
    .map((row) => ({
      membershipId: row.id,
      mediaId: row.media_id,
      profileName: profileById.get(row.profile_id) || row.profile_id
    }))
    .sort((a, b) => a.profileName.localeCompare(b.profileName, "fr"));

  renderManagedMembers(rows);
}

async function loadManagedMediaRequests() {
  const managerSectionEl = document.querySelector("#media-manager-section");
  if (!managerSectionEl) return;

  const scopedMediaRows = accessState.isAdmin ? state.mediaOutlets : getEditableMediaRows();
  if (!accessState.isAdmin && !scopedMediaRows.length) {
    managerSectionEl.style.display = "none";
    return;
  }
  managerSectionEl.style.display = "";

  const mediaById = new Map(state.mediaOutlets.map((media) => [media.id, media.name]));
  const profileById = new Map(state.profiles.map((profile) => [profile.id, profile.username]));

  const mediaIds = scopedMediaRows.map((media) => media.id);
  if (!accessState.isAdmin && !mediaIds.length) {
    renderManagedRequests([]);
    return;
  }

  const data = await fetchPagedRows((from, to) => {
    let query = supabase
      .from("profile_media_memberships")
      .select("id, profile_id, media_id, status, requested_at")
      .eq("status", "pending")
      .order("requested_at", { ascending: false })
      .range(from, to);

    if (!accessState.isAdmin) {
      query = query.in("media_id", mediaIds);
    }

    return query;
  });

  const rows = (data || []).map((row) => ({
    id: row.id,
    mediaName: mediaById.get(row.media_id) || "Média",
    profileName: profileById.get(row.profile_id) || row.profile_id,
    status: row.status
  }));

  renderManagedRequests(rows);
}

async function ensureAdminOrManager() {
  const session = await requireAuth("/login.html");
  if (!session) return null;

  const currentProfile = await getCurrentProfile();
  const { data: managedMedias, error: managedError } = await supabase
    .from("media_outlets")
    .select("id")
    .eq("admin_profile_id", session.user.id);

  if (managedError) throw managedError;

  const isAdmin = Boolean(currentProfile?.is_admin);
  const managedMediaIds = new Set((managedMedias || []).map((media) => media.id));
  if (!isAdmin && managedMediaIds.size === 0) {
    setMessage("#page-message", "Accès réservé aux administrateurs et gestionnaires de média.", true);
    document.querySelector("#admin-root").style.display = "none";
    return null;
  }

  accessState.session = session;
  accessState.userId = session.user.id;
  accessState.isAdmin = isAdmin;
  accessState.managedMediaIds = managedMediaIds;

  setAdminSectionsVisibility(isAdmin);

  const mediaRoleHintEl = document.querySelector("#media-role-hint");
  if (mediaRoleHintEl) {
    mediaRoleHintEl.textContent = isAdmin
      ? "Mode admin: création et édition de tous les médias."
      : "Mode gestionnaire: édition uniquement de tes médias.";
  }

  const managerScopeEl = document.querySelector("#media-manager-scope");
  if (managerScopeEl) {
    managerScopeEl.textContent = isAdmin
      ? "Tu vois toutes les demandes de rattachement."
      : "Tu vois uniquement les demandes liées à tes médias.";
  }

  const membershipMediaLabel = document.querySelector("#membership-media-id")?.closest("label");
  if (membershipMediaLabel) {
    membershipMediaLabel.classList.toggle("form-span-2", !isAdmin);
  }

  return session;
}

async function loadProfilesForMediaAdmin() {
  const data = await fetchAllRows("profiles", "id, username");
  state.profiles = (data || []).sort((a, b) => (a.username || "").localeCompare(b.username || "", "fr"));
  renderProfileOptions();
}

function renderAdminUsers(rows) {
  const body = document.querySelector("#admin-users-table-body");
  if (!body) return;

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="5">Aucun utilisateur.</td></tr>`;
    return;
  }

  const formatAcceptedRules = (value) => {
    if (!value) return "Non";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "Oui";
    return `Oui (${date.toLocaleDateString("fr-FR")})`;
  };

  const formatStatusLabel = (value) => {
    const status = String(value || "active").toLowerCase();
    if (status === "suspended") return "Suspendu";
    if (status === "banned") return "Banni";
    return "Actif";
  };

  body.innerHTML = rows
    .map(
      (row) => `
        <tr>
          <td>${escapeHTML(row.email || "-")}</td>
          <td>${row.user_id ? `<a href="/user.html?id=${escapeHTML(row.user_id)}" class="film-link">${escapeHTML(row.username || "-")}</a>` : escapeHTML(row.username || "-")}</td>
          <td><span class="admin-user-status-badge status-${escapeHTML(row.moderation_status || "active")}">${formatStatusLabel(row.moderation_status)}</span></td>
          <td>${escapeHTML(formatAcceptedRules(row.accepted_rules_at))}</td>
          <td>
            <div class="inline-actions admin-user-actions">
              <button
                type="button"
                class="ghost-button"
                data-admin-reset-email="${escapeHTML(row.email || "")}"
              >
                Envoyer reset
              </button>
              <button
                type="button"
                class="ghost-button"
                data-admin-moderation-user-id="${escapeHTML(row.user_id || "")}"
                data-admin-moderation-status="active"
                ${row.user_id === accessState.userId ? "disabled" : ""}
              >
                Réactiver
              </button>
              <button
                type="button"
                class="ghost-button"
                data-admin-moderation-user-id="${escapeHTML(row.user_id || "")}"
                data-admin-moderation-status="suspended"
                ${row.user_id === accessState.userId ? "disabled" : ""}
              >
                Suspendre
              </button>
              <button
                type="button"
                class="ghost-button"
                data-admin-moderation-user-id="${escapeHTML(row.user_id || "")}"
                data-admin-moderation-status="banned"
                ${row.user_id === accessState.userId ? "disabled" : ""}
              >
                Bannir
              </button>
            </div>
          </td>
        </tr>
      `
    )
    .join("");
}

async function loadAdminUsers() {
  const { data, error } = await supabase.rpc("admin_list_users");
  if (error) throw error;
  renderAdminUsers(data || []);
}

function bindAdminResetActions() {
  document.querySelector("#admin-users-table-body")?.addEventListener("click", async (event) => {
    const moderationButton = event.target.closest("button[data-admin-moderation-user-id]");
    if (moderationButton) {
      const userId = moderationButton.dataset.adminModerationUserId?.trim();
      const nextStatus = moderationButton.dataset.adminModerationStatus?.trim();
      if (!userId || !nextStatus) return;

      if (userId === accessState.userId) {
        setMessage("#admin-users-message", "Tu ne peux pas modifier le statut de ton propre compte ici.", true);
        return;
      }

      try {
        const { error } = await supabase
          .from("profiles")
          .update({ moderation_status: nextStatus, moderation_note: null })
          .eq("id", userId);
        if (error) throw error;

        const statusLabel = nextStatus === "banned"
          ? "banni"
          : nextStatus === "suspended"
            ? "suspendu"
            : "réactivé";
        setMessage("#admin-users-message", `Compte ${statusLabel}.`);
        await Promise.all([loadAdminUsers(), loadProfilesForMediaAdmin()]);
      } catch (error) {
        setMessage("#admin-users-message", error.message || "Mise à jour du statut impossible.", true);
      }
      return;
    }

    const button = event.target.closest("button[data-admin-reset-email]");
    if (!button) return;

    const email = button.dataset.adminResetEmail?.trim();
    if (!email) {
      setMessage("#admin-users-message", "Email manquant pour cet utilisateur.", true);
      return;
    }

    const captchaController = await getAdminResetCaptchaController();
    if (!captchaController.ensureToken()) return;

    try {
      const redirectTo = `${window.location.origin}/update-password.html`;
      const { error } = await supabase.auth.resetPasswordForEmail(email, {
        redirectTo,
        captchaToken: captchaController.getToken()
      });
      if (error) throw error;

      setMessage("#admin-users-message", `Email de réinitialisation envoyé à ${email}.`);
    } catch (error) {
      setMessage(
        "#admin-users-message",
        error.message || "Impossible d'envoyer l'email de réinitialisation.",
        true
      );
    } finally {
      captchaController.reset();
    }
  });
}

const SUSPENDED_REVIEW_CONTENT_LABELS = {
  film: "Film",
  episode: "Épisode",
  season: "Saison",
  series: "Série"
};

const SUSPENDED_REVIEW_PAGE_BY_TYPE = {
  film: "film",
  episode: "episode",
  season: "season",
  series: "series"
};

function renderSuspendedReviews(rows) {
  const body = document.querySelector("#admin-suspended-reviews-body");
  if (!body) return;

  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="7">Aucun avis suspendu.</td></tr>`;
    return;
  }

  body.innerHTML = rows
    .map((row) => {
      const page = SUSPENDED_REVIEW_PAGE_BY_TYPE[row.content_type];
      const contentLink = page && row.content_id
        ? `<a href="/${page}.html?id=${escapeHTML(row.content_id)}" class="film-link">${escapeHTML(row.content_label || "-")}</a>`
        : escapeHTML(row.content_label || "-");
      const typeLabel = SUSPENDED_REVIEW_CONTENT_LABELS[row.content_type] || "";
      const score = row.score === null || row.score === undefined
        ? "-"
        : String(Number(row.score)).replace(".", ",");
      const suspendedAt = row.suspended_at
        ? new Date(row.suspended_at).toLocaleDateString("fr-FR")
        : "-";
      const reviewText = String(row.review || "").trim();

      return `
        <tr>
          <td><a href="/user.html?id=${escapeHTML(row.user_id || "")}" class="film-link">${escapeHTML(row.username || "-")}</a></td>
          <td>${typeLabel ? `${escapeHTML(typeLabel)} – ` : ""}${contentLink}</td>
          <td>${escapeHTML(score)}</td>
          <td class="admin-suspended-review-text">${reviewText ? escapeHTML(reviewText) : "<em>(pas de critique)</em>"}</td>
          <td class="admin-suspended-review-text">${escapeHTML(row.suspension_note || "-")}</td>
          <td>${escapeHTML(suspendedAt)}</td>
          <td>
            <button
              type="button"
              class="ghost-button"
              data-admin-unsuspend-table="${escapeHTML(row.review_table || "")}"
              data-admin-unsuspend-id="${escapeHTML(row.review_id || "")}"
            >
              Lever la suspension
            </button>
          </td>
        </tr>
      `;
    })
    .join("");
}

async function loadSuspendedReviews() {
  const { data, error } = await supabase.rpc("admin_list_suspended_reviews");
  if (error) {
    setMessage(
      "#admin-suspended-reviews-message",
      `${error.message || "Chargement impossible."} (as-tu appliqué la dernière version de supabase/schema.sql ?)`,
      true
    );
    renderSuspendedReviews([]);
    return;
  }
  renderSuspendedReviews(data || []);
}

function bindSuspendedReviewsActions() {
  document.querySelector("#admin-suspended-reviews-body")?.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-admin-unsuspend-id]");
    if (!button) return;

    const table = button.dataset.adminUnsuspendTable;
    const id = button.dataset.adminUnsuspendId;
    if (!table || !id) return;

    const confirmed = window.confirm("Lever la suspension ? L'avis redeviendra visible par tous.");
    if (!confirmed) return;

    button.disabled = true;
    try {
      const { error } = await supabase.rpc("admin_set_review_suspension", {
        p_table: table,
        p_review_id: id,
        p_suspended: false,
        p_note: null
      });
      if (error) throw error;

      setMessage("#admin-suspended-reviews-message", "Suspension levée : l'avis est de nouveau visible.");
      await loadSuspendedReviews();
    } catch (error) {
      button.disabled = false;
      setMessage("#admin-suspended-reviews-message", error.message || "Impossible de lever la suspension.", true);
    }
  });
}

function bindCreateMedia() {
  document.querySelector("#media-id")?.addEventListener("change", (event) => {
    fillMediaForm(event.target.value || "");
  });

  document.querySelector("#media-avatar-url")?.addEventListener("input", (event) => {
    renderMediaAvatarPreview(event.target.value.trim());
  });

  document.querySelector("#media-avatar-file")?.addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    if (!file) {
      renderMediaAvatarPreview(document.querySelector("#media-avatar-url").value.trim());
      return;
    }

    const objectURL = URL.createObjectURL(file);
    renderMediaAvatarPreview(objectURL);
    window.setTimeout(() => URL.revokeObjectURL(objectURL), 3000);
  });

  document.querySelector("#create-media-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const selectedMediaId = document.querySelector("#media-id").value || "";
    const currentMedia = state.mediaOutlets.find((item) => item.id === selectedMediaId) || null;
    const avatarFile = document.querySelector("#media-avatar-file")?.files?.[0] || null;
    let avatarURL = document.querySelector("#media-avatar-url").value.trim() || null;

    if (!accessState.isAdmin && !selectedMediaId) {
      setMessage("#create-media-message", "Tu peux uniquement modifier un média dont tu es gestionnaire.", true);
      return;
    }

    if (selectedMediaId && !canEditMedia(selectedMediaId)) {
      setMessage("#create-media-message", "Tu ne peux modifier que ton média.", true);
      return;
    }

    const payload = {
      name: document.querySelector("#media-name").value.trim(),
      twitter_url: document.querySelector("#media-twitter-url").value.trim() || null,
      instagram_url: document.querySelector("#media-instagram-url").value.trim() || null,
      youtube_url: document.querySelector("#media-youtube-url").value.trim() || null,
      tiktok_url: document.querySelector("#media-tiktok-url").value.trim() || null,
      website_url: document.querySelector("#media-website-url").value.trim() || null,
      avatar_url: avatarURL,
      description: document.querySelector("#media-description").value.trim() || null
    };

    if (!payload.name) {
      setMessage("#create-media-message", "Le nom du média est obligatoire.", true);
      return;
    }

    try {
      if (avatarFile) {
        avatarURL = await uploadMediaAvatar(avatarFile);
        payload.avatar_url = avatarURL;
      } else if (!avatarURL && currentMedia?.avatar_url) {
        payload.avatar_url = currentMedia.avatar_url;
      }

      if (selectedMediaId) {
        if (accessState.isAdmin) {
          payload.admin_profile_id = document.querySelector("#media-admin-profile-id").value || null;
        }

        const { error } = await supabase.from("media_outlets").update(payload).eq("id", selectedMediaId);
        if (error) throw error;
        setMessage("#create-media-message", "Média mis à jour.");
        await loadMediaOutlets(selectedMediaId);
      } else {
        payload.admin_profile_id = document.querySelector("#media-admin-profile-id").value || null;
        const { data: inserted, error } = await supabase
          .from("media_outlets")
          .insert(payload)
          .select("id")
          .single();
        if (error) throw error;
        setMessage("#create-media-message", "Média créé.");
        await loadMediaOutlets(inserted?.id || "");
      }

      await loadManagedMediaRequests();
    } catch (error) {
      setMessage("#create-media-message", error.message || "Enregistrement média impossible.", true);
    }
  });
}

function bindManagedRequestsActions() {
  document.querySelector("#managed-media-requests-body")?.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;

    const membershipId = button.dataset.id;
    if (!membershipId) return;

    const approved = button.dataset.action === "approve-media-membership";
    if (!approved && button.dataset.action !== "reject-media-membership") return;

    try {
      const { error } = await supabase.rpc("admin_decide_media_membership", {
        p_membership_id: membershipId,
        p_approved: approved
      });

      if (error) throw error;

      setMessage("#media-manager-message", "Décision enregistrée.");
      await loadManagedMediaRequests();
      await loadManagedMediaMembers();
    } catch (error) {
      setMessage("#media-manager-message", error.message || "Impossible de traiter la demande.", true);
    }
  });
}

function bindManualMembershipActions() {
  document.querySelector("#membership-media-id")?.addEventListener("change", async () => {
    try {
      await loadManagedMediaMembers();
    } catch (error) {
      setMessage("#media-manager-message", error.message || "Impossible de charger les membres du média.", true);
    }
  });

  const readSelections = () => ({
    mediaId: document.querySelector("#membership-media-id")?.value || "",
    profileId: document.querySelector("#membership-profile-id")?.value || ""
  });

  document.querySelector("#membership-attach-button")?.addEventListener("click", async () => {
    const { mediaId, profileId } = readSelections();
    if (!mediaId || !profileId) {
      setMessage("#media-manager-message", "Sélectionne un média et un profil.", true);
      return;
    }

    if (!canEditMedia(mediaId)) {
      setMessage("#media-manager-message", "Tu ne peux gérer que ton média.", true);
      return;
    }

    try {
      const { error } = await supabase.from("profile_media_memberships").upsert(
        {
          profile_id: profileId,
          media_id: mediaId,
          status: "approved",
          decided_at: new Date().toISOString(),
          decided_by: accessState.userId
        },
        { onConflict: "profile_id,media_id" }
      );
      if (error) throw error;

      setMessage("#media-manager-message", "Profil rattaché.");
      await loadManagedMediaRequests();
      await loadManagedMediaMembers();
    } catch (error) {
      setMessage("#media-manager-message", error.message || "Rattachement impossible.", true);
    }
  });

  document.querySelector("#membership-detach-button")?.addEventListener("click", async () => {
    const { mediaId, profileId } = readSelections();
    if (!mediaId || !profileId) {
      setMessage("#media-manager-message", "Sélectionne un média et un profil.", true);
      return;
    }

    if (!canEditMedia(mediaId)) {
      setMessage("#media-manager-message", "Tu ne peux gérer que ton média.", true);
      return;
    }

    try {
      const { error } = await supabase
        .from("profile_media_memberships")
        .delete()
        .eq("media_id", mediaId)
        .eq("profile_id", profileId);
      if (error) throw error;

      setMessage("#media-manager-message", "Rattachement supprimé.");
      await loadManagedMediaRequests();
      await loadManagedMediaMembers();
    } catch (error) {
      setMessage("#media-manager-message", error.message || "Suppression impossible.", true);
    }
  });
}

function bindManagedMembersActions() {
  document.querySelector("#managed-media-members-body")?.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action='remove-media-member']");
    if (!button) return;

    const membershipId = button.dataset.membershipId;
    const mediaId = button.dataset.mediaId;
    const profileName = button.dataset.profileName || "ce profil";
    if (!membershipId || !mediaId) return;

    if (!canEditMedia(mediaId)) {
      setMessage("#media-manager-message", "Tu ne peux gérer que ton média.", true);
      return;
    }

    const confirmed = window.confirm(`Confirmer la suppression du rattachement de ${profileName} ?`);
    if (!confirmed) return;

    try {
      const { error } = await supabase.from("profile_media_memberships").delete().eq("id", membershipId);
      if (error) throw error;

      setMessage("#media-manager-message", `Rattachement supprimé pour ${profileName}.`);
      await loadManagedMediaMembers();
      await loadManagedMediaRequests();
    } catch (error) {
      setMessage("#media-manager-message", error.message || "Suppression impossible.", true);
    }
  });
}

async function loadMediaOutlets(preferredMediaId = "") {
  const { data, error } = await supabase
    .from("media_outlets")
    .select(
      "id, name, admin_profile_id, twitter_url, instagram_url, youtube_url, tiktok_url, website_url, avatar_url, description"
    )
    .order("name", { ascending: true });

  if (error) throw error;

  state.mediaOutlets = data || [];
  renderMediaEditorOptions(preferredMediaId);
  renderMembershipMediaOptions();
  await loadManagedMediaMembers();
}

function renderFilmOptions() {
  document.querySelector("#film-id").innerHTML = [
    `<option value="">Nouveau film</option>`,
    ...state.films.map((film) => `<option value="${film.id}">${escapeHTML(film.title)}</option>`)
  ].join("");
  syncSearchableSelect("film-id");
}

function fillFilmForm(filmId) {
  const row = state.films.find((item) => item.id === filmId);

  document.querySelector("#film-title").value = row?.title || "";
  document.querySelector("#film-slug").value = row?.slug || "";
  document.querySelector("#film-release-date").value = row?.release_date || "";
  document.querySelector("#film-franchise").value = row?.franchise || "MCU";
  document.querySelector("#film-phase").value = row?.phase || "";
  document.querySelector("#film-type").value = row?.type || "Film";
  document.querySelector("#film-poster-url").value = row?.poster_url || "";
  document.querySelector("#film-justwatch-name").value = row?.justwatch_name || "";
  document.querySelector("#film-justwatch-year").value = row?.just_watch_year || "";
  document.querySelector("#film-synopsis").value = row?.synopsis || "";
}

function renderSeriesOptions() {
  const seriesOptions = [
    `<option value="">Nouvelle série</option>`,
    ...state.series.map((serie) => `<option value="${serie.id}">${escapeHTML(serie.title)}</option>`)
  ].join("");

  const seasonSeriesOptions = [
    `<option value="">Sélectionne une série</option>`,
    ...state.series.map((serie) => `<option value="${serie.id}">${escapeHTML(serie.title)}</option>`)
  ].join("");

  document.querySelector("#series-id").innerHTML = seriesOptions;
  document.querySelector("#season-series-id").innerHTML = seasonSeriesOptions;
  syncSearchableSelect("series-id");
  syncSearchableSelect("season-series-id");
}

function renderSeasonOptions(seriesId = "") {
  const filtered = seriesId ? state.seasons.filter((season) => season.series_id === seriesId) : [];

  document.querySelector("#season-id").innerHTML = [
    `<option value="">Nouvelle saison</option>`,
    ...filtered.map((season) => `<option value="${season.id}">S${season.season_number} - ${escapeHTML(season.name)}</option>`)
  ].join("");
  syncSearchableSelect("season-id");

  const episodeSeasonOptions = [
    `<option value="">Sélectionne une saison</option>`,
    ...state.seasons.map((season) => {
      const serie = state.series.find((item) => item.id === season.series_id);
      const serieName = serie?.title || "Série";
      return `<option value="${season.id}">${escapeHTML(serieName)} - S${season.season_number} - ${escapeHTML(season.name)}</option>`;
    })
  ].join("");

  const episodeSeasonEl = document.querySelector("#episode-season-id");
  if (episodeSeasonEl) {
    episodeSeasonEl.innerHTML = episodeSeasonOptions;
    syncSearchableSelect("episode-season-id");
  }

  const bulkSeasonEl = document.querySelector("#episode-bulk-season-id");
  if (bulkSeasonEl) {
    bulkSeasonEl.innerHTML = episodeSeasonOptions;
    syncSearchableSelect("episode-bulk-season-id");
  }
}

function renderEpisodeOptions(seasonId = "") {
  const filtered = seasonId ? state.episodes.filter((episode) => episode.season_id === seasonId) : [];

  const episodeSelectEl = document.querySelector("#episode-id");
  if (!episodeSelectEl) return;

  episodeSelectEl.innerHTML = [
    `<option value="">Nouvel épisode</option>`,
    ...filtered
      .sort((a, b) => a.episode_number - b.episode_number)
      .map((episode) => {
        const slugLabel = episode.slug ? ` (${escapeHTML(episode.slug)})` : "";
        return `<option value="${episode.id}">Ep ${episode.episode_number} - ${escapeHTML(episode.title)}${slugLabel}</option>`;
      })
  ].join("");

  syncSearchableSelect("episode-id");
  updateEpisodeDeleteButtonState();
}

function updateEpisodeDeleteButtonState() {
  const deleteButtonEl = document.querySelector("#episode-delete-button");
  if (!deleteButtonEl) return;

  const selectedEpisodeId = document.querySelector("#episode-id")?.value || "";
  deleteButtonEl.disabled = !selectedEpisodeId;
}

function fillSeriesForm(seriesId) {
  const row = state.series.find((item) => item.id === seriesId);

  document.querySelector("#series-title").value = row?.title || "";
  document.querySelector("#series-slug").value = row?.slug || "";
  document.querySelector("#series-synopsis").value = row?.synopsis || "";
  document.querySelector("#series-poster-url").value = row?.poster_url || "";
  document.querySelector("#series-justwatch-name").value = row?.justwatch_name || "";
  document.querySelector("#series-justwatch-year").value = row?.just_watch_year || "";
  document.querySelector("#series-start-date").value = row?.start_date || "";
  document.querySelector("#series-end-date").value = row?.end_date || "";
  document.querySelector("#series-franchise").value = row?.franchise || "MCU";
  document.querySelector("#series-type").value = row?.type || "Serie";
}

function fillSeasonForm(seasonId) {
  const row = state.seasons.find((item) => item.id === seasonId);

  if (row) {
    document.querySelector("#season-series-id").value = row.series_id;
  }

  document.querySelector("#season-name").value = row?.name || "";
  document.querySelector("#season-number").value = row?.season_number || "";
  document.querySelector("#season-slug").value = row?.slug || "";
  document.querySelector("#season-poster-url").value = row?.poster_url || "";
  document.querySelector("#season-start-date").value = row?.start_date || "";
  document.querySelector("#season-end-date").value = row?.end_date || "";
  document.querySelector("#season-phase").value = row?.phase || "";

  renderSeasonOptions(document.querySelector("#season-series-id").value || "");
  document.querySelector("#season-id").value = seasonId || "";
  syncSearchableSelect("season-series-id");
  syncSearchableSelect("season-id");
}

function fillEpisodeForm(episodeId) {
  const row = state.episodes.find((item) => item.id === episodeId);

  if (row) {
    document.querySelector("#episode-season-id").value = row.season_id;
  }

  document.querySelector("#episode-number").value = row?.episode_number || "";
  document.querySelector("#episode-title").value = row?.title || "";
  document.querySelector("#episode-slug").value = row?.slug || "";
  document.querySelector("#episode-air-date").value = row?.air_date || "";

  renderEpisodeOptions(document.querySelector("#episode-season-id").value || "");
  document.querySelector("#episode-id").value = episodeId || "";
  syncSearchableSelect("episode-season-id");
  syncSearchableSelect("episode-id");
  updateEpisodeDeleteButtonState();
}

async function refreshSeriesData() {
  const [films, series, seasons, episodes] = await Promise.all([
    fetchAllRows("films", "id, title, slug, release_date, franchise, phase, type, poster_url, justwatch_name, just_watch_year, synopsis", "release_date", true),
    fetchAllRows("series", "id, title, slug, synopsis, poster_url, justwatch_name, just_watch_year, start_date, end_date, franchise, type", "title", true),
    fetchAllRows("series_seasons", "id, series_id, name, season_number, slug, poster_url, start_date, end_date, phase", "season_number", true),
    fetchAllRows("series_episodes", "id, season_id, episode_number, title, slug, air_date", "episode_number", true)
  ]);

  state.films = films || [];
  state.series = series || [];
  state.seasons = seasons || [];
  state.episodes = episodes || [];

  const selectedFilmId = document.querySelector("#film-id")?.value || "";
  const selectedSeriesId = document.querySelector("#series-id")?.value || "";
  const selectedSeasonSeriesId = document.querySelector("#season-series-id")?.value || "";
  const selectedSeasonId = document.querySelector("#season-id")?.value || "";
  const selectedEpisodeSeasonId = document.querySelector("#episode-season-id")?.value || "";
  const selectedEpisodeId = document.querySelector("#episode-id")?.value || "";
  const selectedBulkEpisodeSeasonId = document.querySelector("#episode-bulk-season-id")?.value || "";

  renderFilmOptions();
  document.querySelector("#film-id").value = state.films.some((f) => f.id === selectedFilmId) ? selectedFilmId : "";
  syncSearchableSelect("film-id");
  fillFilmForm(document.querySelector("#film-id").value || "");

  renderSeriesOptions();
  document.querySelector("#series-id").value = state.series.some((s) => s.id === selectedSeriesId) ? selectedSeriesId : "";
  syncSearchableSelect("series-id");
  fillSeriesForm(document.querySelector("#series-id").value || "");

  renderSeasonOptions(selectedSeasonSeriesId);
  document.querySelector("#season-series-id").value = state.series.some((s) => s.id === selectedSeasonSeriesId) ? selectedSeasonSeriesId : "";
  syncSearchableSelect("season-series-id");
  renderSeasonOptions(document.querySelector("#season-series-id").value || "");
  document.querySelector("#season-id").value = state.seasons.some((s) => s.id === selectedSeasonId) ? selectedSeasonId : "";
  syncSearchableSelect("season-id");
  if (document.querySelector("#season-id").value) fillSeasonForm(document.querySelector("#season-id").value);

  document.querySelector("#episode-season-id").value = state.seasons.some((s) => s.id === selectedEpisodeSeasonId) ? selectedEpisodeSeasonId : "";
  syncSearchableSelect("episode-season-id");
  renderEpisodeOptions(document.querySelector("#episode-season-id").value || "");
  document.querySelector("#episode-id").value = state.episodes.some((e) => e.id === selectedEpisodeId) ? selectedEpisodeId : "";
  syncSearchableSelect("episode-id");
  if (document.querySelector("#episode-id").value) fillEpisodeForm(document.querySelector("#episode-id").value);
  updateEpisodeDeleteButtonState();

  const bulkSeasonEl = document.querySelector("#episode-bulk-season-id");
  if (bulkSeasonEl) {
    bulkSeasonEl.value = state.seasons.some((s) => s.id === selectedBulkEpisodeSeasonId) ? selectedBulkEpisodeSeasonId : "";
    syncSearchableSelect("episode-bulk-season-id");
  }
}

function normalizeBulkDate(rawDate) {
  const raw = (rawDate || "").trim();
  if (!raw) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;

  const frMatch = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (frMatch) {
    const [, day, month, year] = frMatch;
    return `${year}-${month}-${day}`;
  }

  return undefined;
}

function getBulkRowsValues() {
  return Array.from(document.querySelectorAll("[data-bulk-row]")).map((row, index) => ({
    index: index + 1,
    episode_number: row.querySelector("[data-field='episode-number']")?.value?.trim() || "",
    title: row.querySelector("[data-field='episode-title']")?.value?.trim() || "",
    slug: row.querySelector("[data-field='episode-slug']")?.value?.trim() || "",
    air_date: row.querySelector("[data-field='episode-air-date']")?.value?.trim() || ""
  }));
}

function renderBulkEpisodeRows(count, previousRows = []) {
  const container = document.querySelector("#episode-bulk-rows");
  if (!container) return;

  const safeCount = Math.min(Math.max(Number(count) || 1, 1), 50);
  container.innerHTML = Array.from({ length: safeCount }, (_, idx) => {
    const row = previousRows[idx] || {};
    const episodeNumber = row.episode_number || String(idx + 1);
    const title = escapeHTML(row.title || "");
    const slug = escapeHTML(row.slug || "");
    const airDate = escapeHTML(row.air_date || "");
    return `
      <tr class="bulk-episode-row" data-bulk-row>
        <td class="bulk-episode-index">${idx + 1}</td>
        <td><input data-field="episode-number" type="number" min="1" step="1" value="${escapeHTML(episodeNumber)}" placeholder="Numéro" /></td>
        <td><input data-field="episode-title" type="text" value="${title}" placeholder="Titre épisode" /></td>
        <td><input data-field="episode-slug" type="text" value="${slug}" placeholder="Slug (optionnel)" /></td>
        <td><input data-field="episode-air-date" type="text" value="${airDate}" placeholder="Date (YYYY-MM-DD ou DD/MM/YYYY)" /></td>
      </tr>
    `;
  }).join("");

  const countInput = document.querySelector("#episode-bulk-count");
  if (countInput) countInput.value = String(safeCount);
}

function parseBulkEpisodesRows() {
  const rows = getBulkRowsValues();
  if (!rows.length) {
    throw new Error("Aucune ligne à importer.");
  }

  const parsed = [];
  const seenEpisodeNumbers = new Set();
  for (const row of rows) {
    const episodeNumber = Number(row.episode_number.replace(/^ep\.?\s*/i, ""));
    if (!Number.isInteger(episodeNumber) || episodeNumber < 1) {
      throw new Error(`Ligne ${row.index}: numéro d'épisode invalide.`);
    }
    if (seenEpisodeNumbers.has(episodeNumber)) {
      throw new Error(`Ligne ${row.index}: numéro d'épisode dupliqué.`);
    }
    seenEpisodeNumbers.add(episodeNumber);

    if (!row.title) {
      throw new Error(`Ligne ${row.index}: titre obligatoire.`);
    }

    const airDate = normalizeBulkDate(row.air_date);
    if (airDate === undefined) {
      throw new Error(`Ligne ${row.index}: date invalide (utilise YYYY-MM-DD ou DD/MM/YYYY).`);
    }

    parsed.push({
      episode_number: episodeNumber,
      title: row.title,
      slug: row.slug || null,
      air_date: airDate || null
    });
  }

  return parsed.sort((a, b) => a.episode_number - b.episode_number);
}

function fillBulkTableFromPaste(event) {
  const input = event.target;
  if (!(input instanceof HTMLInputElement)) return;
  if (!input.dataset.field) return;

  const raw = event.clipboardData?.getData("text/plain") || "";
  if (!raw.includes("\n") && !raw.includes("\t")) return;

  const matrix = raw
    .replace(/\r/g, "")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => line.split("\t"));
  if (!matrix.length) return;

  const fields = ["episode-number", "episode-title", "episode-slug", "episode-air-date"];
  const startFieldIndex = fields.indexOf(input.dataset.field);
  if (startFieldIndex === -1) return;

  const previousRows = getBulkRowsValues();
  let rowEls = Array.from(document.querySelectorAll("[data-bulk-row]"));
  const startRowEl = input.closest("[data-bulk-row]");
  const startRowIndex = rowEls.indexOf(startRowEl);
  if (startRowIndex < 0) return;

  const neededRows = startRowIndex + matrix.length;
  if (neededRows > previousRows.length) {
    renderBulkEpisodeRows(neededRows, previousRows);
    rowEls = Array.from(document.querySelectorAll("[data-bulk-row]"));
  }

  event.preventDefault();

  matrix.forEach((columns, rowOffset) => {
    const rowEl = rowEls[startRowIndex + rowOffset];
    if (!rowEl) return;

    if (startFieldIndex === 0 && columns.length === 3) {
      const legacyFields = ["episode-number", "episode-title", "episode-air-date"];
      columns.forEach((value, legacyIndex) => {
        const field = legacyFields[legacyIndex];
        if (!field) return;
        const cellInput = rowEl.querySelector(`[data-field='${field}']`);
        if (cellInput) cellInput.value = value.trim();
      });
      return;
    }

    columns.forEach((value, columnOffset) => {
      const field = fields[startFieldIndex + columnOffset];
      if (!field) return;
      const cellInput = rowEl.querySelector(`[data-field='${field}']`);
      if (cellInput) cellInput.value = value.trim();
    });
  });
}

function bindSeriesForms() {
  document.querySelector("#film-id")?.addEventListener("change", () => {
    fillFilmForm(document.querySelector("#film-id").value || "");
  });

  document.querySelector("#film-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const id = document.querySelector("#film-id").value || null;
    const payload = {
      id: id || undefined,
      title: document.querySelector("#film-title").value.trim(),
      slug: document.querySelector("#film-slug").value.trim() || null,
      release_date: document.querySelector("#film-release-date").value || null,
      franchise: document.querySelector("#film-franchise").value.trim() || "MCU",
      phase: document.querySelector("#film-phase").value.trim() || null,
      type: document.querySelector("#film-type").value.trim() || "Film",
      poster_url: document.querySelector("#film-poster-url").value.trim() || null,
      justwatch_name: document.querySelector("#film-justwatch-name").value.trim() || null,
      just_watch_year: Number(document.querySelector("#film-justwatch-year").value) || null,
      synopsis: document.querySelector("#film-synopsis").value.trim() || null
    };

    if (!payload.title) {
      setMessage("#film-message", "Le titre est obligatoire.", true);
      return;
    }

    if (!id) delete payload.id;

    try {
      const { error } = await supabase.from("films").upsert(payload);
      if (error) throw error;
      setMessage("#film-message", "Film enregistré.");
      await refreshSeriesData();
    } catch (error) {
      setMessage("#film-message", error.message || "Enregistrement film impossible.", true);
    }
  });

  document.querySelector("#series-id")?.addEventListener("change", () => {
    fillSeriesForm(document.querySelector("#series-id").value || "");
  });

  document.querySelector("#series-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const id = document.querySelector("#series-id").value || null;
    const payload = {
      id: id || undefined,
      title: document.querySelector("#series-title").value.trim(),
      slug: document.querySelector("#series-slug").value.trim() || null,
      synopsis: document.querySelector("#series-synopsis").value.trim() || null,
      poster_url: document.querySelector("#series-poster-url").value.trim() || null,
      justwatch_name: document.querySelector("#series-justwatch-name").value.trim() || null,
      just_watch_year: Number(document.querySelector("#series-justwatch-year").value) || null,
      start_date: document.querySelector("#series-start-date").value || null,
      end_date: document.querySelector("#series-end-date").value || null,
      franchise: document.querySelector("#series-franchise").value.trim() || "MCU",
      type: document.querySelector("#series-type").value.trim() || "Serie"
    };

    if (!payload.title) {
      setMessage("#series-message", "Le titre est obligatoire.", true);
      return;
    }

    if (!id) delete payload.id;

    try {
      const { error } = await supabase.from("series").upsert(payload);
      if (error) throw error;
      setMessage("#series-message", "Série enregistrée.");
      await refreshSeriesData();
    } catch (error) {
      setMessage("#series-message", error.message || "Enregistrement série impossible.", true);
    }
  });

  document.querySelector("#season-series-id")?.addEventListener("change", () => {
    renderSeasonOptions(document.querySelector("#season-series-id").value || "");
    fillSeasonForm("");
  });

  document.querySelector("#season-id")?.addEventListener("change", () => {
    fillSeasonForm(document.querySelector("#season-id").value || "");
  });

  document.querySelector("#season-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const id = document.querySelector("#season-id").value || null;
    const seriesId = document.querySelector("#season-series-id").value || null;

    const payload = {
      id: id || undefined,
      series_id: seriesId,
      name: document.querySelector("#season-name").value.trim(),
      season_number: Number(document.querySelector("#season-number").value),
      slug: document.querySelector("#season-slug").value.trim() || null,
      poster_url: document.querySelector("#season-poster-url").value.trim() || null,
      start_date: document.querySelector("#season-start-date").value || null,
      end_date: document.querySelector("#season-end-date").value || null,
      phase: document.querySelector("#season-phase").value.trim() || null
    };

    if (!payload.series_id || !payload.name || !Number.isInteger(payload.season_number) || payload.season_number < 1) {
      setMessage("#season-message", "Série, nom et numéro de saison sont obligatoires.", true);
      return;
    }

    if (!id) delete payload.id;

    try {
      const { error } = await supabase.from("series_seasons").upsert(payload);
      if (error) throw error;
      setMessage("#season-message", "Saison enregistrée.");
      await refreshSeriesData();
      renderSeasonOptions(seriesId);
    } catch (error) {
      setMessage("#season-message", error.message || "Enregistrement saison impossible.", true);
    }
  });

  document.querySelector("#episode-season-id")?.addEventListener("change", () => {
    renderEpisodeOptions(document.querySelector("#episode-season-id").value || "");
    fillEpisodeForm("");
  });

  document.querySelector("#episode-id")?.addEventListener("change", () => {
    fillEpisodeForm(document.querySelector("#episode-id").value || "");
  });

  document.querySelector("#episode-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const id = document.querySelector("#episode-id").value || null;
    const seasonId = document.querySelector("#episode-season-id").value || null;

    const payload = {
      id: id || undefined,
      season_id: seasonId,
      episode_number: Number(document.querySelector("#episode-number").value),
      title: document.querySelector("#episode-title").value.trim(),
      slug: document.querySelector("#episode-slug").value.trim() || null,
      air_date: document.querySelector("#episode-air-date").value || null
    };

    if (!payload.season_id || !payload.title || !Number.isInteger(payload.episode_number) || payload.episode_number < 1) {
      setMessage("#episode-message", "Saison, numéro et titre sont obligatoires.", true);
      return;
    }

    if (!id) delete payload.id;

    try {
      const { error } = await supabase.from("series_episodes").upsert(payload);
      if (error) throw error;
      setMessage("#episode-message", "Épisode enregistré.");
      await refreshSeriesData();
      renderEpisodeOptions(seasonId);
    } catch (error) {
      setMessage("#episode-message", error.message || "Enregistrement épisode impossible.", true);
    }
  });

  document.querySelector("#episode-delete-button")?.addEventListener("click", async () => {
    const episodeId = document.querySelector("#episode-id").value || null;
    const seasonId = document.querySelector("#episode-season-id").value || "";

    if (!episodeId) {
      setMessage("#episode-message", "Sélectionne un épisode existant à supprimer.", true);
      return;
    }

    const episodeRow = state.episodes.find((item) => item.id === episodeId);
    const episodeLabel = episodeRow
      ? `Ep ${episodeRow.episode_number} - ${episodeRow.title}`
      : "cet épisode";
    const confirmed = window.confirm(`Confirmer la suppression de ${episodeLabel} ?`);
    if (!confirmed) return;

    try {
      const { error } = await supabase.from("series_episodes").delete().eq("id", episodeId);
      if (error) throw error;

      setMessage("#episode-message", "Épisode supprimé.");
      await refreshSeriesData();

      const episodeSeasonEl = document.querySelector("#episode-season-id");
      if (episodeSeasonEl && seasonId && state.seasons.some((season) => season.id === seasonId)) {
        episodeSeasonEl.value = seasonId;
      }
      renderEpisodeOptions(seasonId);
      fillEpisodeForm("");
    } catch (error) {
      setMessage("#episode-message", error.message || "Suppression épisode impossible.", true);
    }
  });

  document.querySelector("#episode-bulk-form")?.addEventListener("submit", async (event) => {
    event.preventDefault();

    const seasonId = document.querySelector("#episode-bulk-season-id").value || null;

    if (!seasonId) {
      setMessage("#episode-bulk-message", "Sélectionne une saison.", true);
      return;
    }

    let episodes;
    try {
      episodes = parseBulkEpisodesRows();
    } catch (error) {
      setMessage("#episode-bulk-message", error.message || "Format bulk invalide.", true);
      return;
    }

    const payload = episodes.map((episode) => ({
      season_id: seasonId,
      episode_number: episode.episode_number,
      title: episode.title,
      slug: episode.slug,
      air_date: episode.air_date
    }));

    try {
      const { error } = await supabase
        .from("series_episodes")
        .upsert(payload, { onConflict: "season_id,episode_number" });
      if (error) throw error;

      setMessage("#episode-bulk-message", `${episodes.length} épisode(s) importé(s).`);
      await refreshSeriesData();
      renderEpisodeOptions(seasonId);
    } catch (error) {
      setMessage("#episode-bulk-message", error.message || "Import bulk impossible.", true);
    }
  });

  document.querySelector("#episode-bulk-generate")?.addEventListener("click", () => {
    const count = Number(document.querySelector("#episode-bulk-count")?.value || 1);
    const previousRows = getBulkRowsValues();
    renderBulkEpisodeRows(count, previousRows);
  });

  document.querySelector("#episode-bulk-count")?.addEventListener("change", () => {
    const count = Number(document.querySelector("#episode-bulk-count")?.value || 1);
    const previousRows = getBulkRowsValues();
    renderBulkEpisodeRows(count, previousRows);
  });

  document.querySelector("#episode-bulk-rows")?.addEventListener("paste", (event) => {
    fillBulkTableFromPaste(event);
  });

  renderBulkEpisodeRows(Number(document.querySelector("#episode-bulk-count")?.value || 6));
}

async function initAdminPage() {
  const session = await ensureAdminOrManager();
  if (!session) return;

  initSearchableAdminSelects();
  await loadProfilesForMediaAdmin();
  await loadMediaOutlets();
  bindCreateMedia();
  bindManagedRequestsActions();
  bindManualMembershipActions();
  bindManagedMembersActions();
  await loadManagedMediaRequests();

  if (accessState.isAdmin) {
    bindCreationTabs();
    await loadAdminUsers();
    bindAdminResetActions();
    bindSuspendedReviewsActions();
    await loadSuspendedReviews();
    bindSeriesForms();
    await refreshSeriesData();
  }
}

initAdminPage();
