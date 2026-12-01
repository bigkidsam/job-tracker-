const STATUSES = ["Saved", "Applied", "Screening", "Interview", "Offer", "Rejected", "Ghosted"];
const KANBAN_STATUSES = ["Saved", "Applied", "Screening", "Interview", "Offer", "Rejected", "Ghosted"];

const OUTREACH_TEMPLATES = [
  {
    title: "7-Day Application Follow-up",
    body: `Hi [Recruiter/Hiring Manager Name],\n\nI applied for the [Role] position at [Company] on [Date] and wanted to reiterate my strong interest. With my background in [Key Skills], I'd love the chance to contribute to your team.\n\nHappy to share any additional details!\nBest,\n[Your Name]`,
  },
  {
    title: "LinkedIn Referral Request",
    body: `Hi [Name],\n\nHope you're doing well! I noticed [Company] is hiring for a [Role] and saw you're on the team. Based on my experience with [Skills], it looks like a great fit. Would you be open to a quick chat or referring me?\n\nThanks so much!\n[Your Name]`,
  },
  {
    title: "Post-Interview Thank You",
    body: `Hi [Interviewer Name],\n\nThank you for taking the time to speak with me today about the [Role] role at [Company]. I especially enjoyed discussing [Specific Topic] and am excited about the challenges the team is tackling.\n\nLooking forward to next steps!\nBest,\n[Your Name]`,
  },
];

let applications = [];
let settings = { weekly_goal: "10" };
let currentView = "table";
let editingAppId = null;
let authState = { protected: false, is_admin: true };
let adminToken = localStorage.getItem("jt_admin_token") || "";

const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add("hidden"), 2500);
}

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

function startOfWeekIso() {
  const d = new Date();
  const day = d.getDay();
  const diff = d.getDate() - day + (day === 0 ? -6 : 1);
  const monday = new Date(d.setDate(diff));
  return monday.toISOString().slice(0, 10);
}

async function api(url, options = {}) {
  const headers = { "Content-Type": "application/json", ...(options.headers || {}) };
  if (adminToken) headers["X-Admin-Token"] = adminToken;
  const res = await fetch(url, {
    ...options,
    headers,
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: "Request failed" }));
    throw new Error(err.error || "Request failed");
  }
  return res.json();
}

function canEdit() {
  return !authState.protected || authState.is_admin;
}

function renderAuthUI() {
  const badge = $("auth-badge");
  const btn = $("btn-auth");
  const editable = canEdit();

  if (!authState.protected) {
    badge.classList.add("hidden");
    btn.classList.add("hidden");
  } else {
    badge.classList.remove("hidden");
    btn.classList.remove("hidden");
    if (authState.is_admin) {
      badge.textContent = "Admin Mode";
      badge.className = "badge badge-admin";
      btn.textContent = "Lock";
    } else {
      badge.textContent = "Read-Only View";
      badge.className = "badge badge-readonly";
      btn.textContent = "Admin Login";
    }
  }

  $("btn-new-app").classList.toggle("hidden", !editable);
  $("label-import-json").classList.toggle("hidden", !editable);
  $("btn-edit-goal").classList.toggle("hidden", !editable);

  const sub = document.querySelector(".subtitle");
  if (sub && authState.db_backend) {
    sub.textContent = `Personal Pipeline & Career CRM · DB: ${authState.db_backend}`;
  }
}

async function loadData() {
  const [auth, apps, sett] = await Promise.all([
    api("/api/auth/status"),
    api("/api/applications"),
    api("/api/settings"),
  ]);
  authState = auth;
  applications = apps;
  settings = sett;
  renderAuthUI();
  renderAll();
}

function getFilteredApps() {
  const q = $("search-input").value.trim().toLowerCase();
  const status = $("filter-status").value;
  const mode = $("filter-mode").value;
  const prio = $("filter-priority").value;
  const sort = $("sort-by").value;

  const filtered = applications.filter((a) => {
    if (status && a.status !== status) return false;
    if (mode && a.work_mode !== mode) return false;
    if (prio && a.priority !== prio) return false;
    if (q) {
      const hay = `${a.company} ${a.role} ${a.skills} ${a.location}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const prioRank = { High: 3, Medium: 2, Low: 1 };
  filtered.sort((a, b) => {
    if (sort === "company") return a.company.localeCompare(b.company);
    if (sort === "priority") return (prioRank[b.priority] || 0) - (prioRank[a.priority] || 0);
    if (sort === "applied") return (b.date_applied || "").localeCompare(a.date_applied || "");
    if (sort === "followup") {
      return (a.next_followup || "9999-99-99").localeCompare(b.next_followup || "9999-99-99");
    }
    return (b.updated_at || "").localeCompare(a.updated_at || "");
  });
  return filtered;
}

function renderKPIs() {
  const total = applications.length;
  const activeStatuses = new Set(["Applied", "Screening", "Interview"]);
  const active = applications.filter((a) => activeStatuses.has(a.status)).length;
  const interviews = applications.filter((a) => a.status === "Interview" || (a.rounds && a.rounds.length > 0)).length;
  const offers = applications.filter((a) => a.status === "Offer").length;
  const appliedPool = applications.filter((a) => a.status !== "Saved").length;
  const responded = applications.filter((a) =>
    ["Screening", "Interview", "Offer"].includes(a.status)
  ).length;
  const rate = appliedPool > 0 ? Math.round((responded / appliedPool) * 100) : 0;

  const today = todayIso();
  const followupsDue = applications.filter(
    (a) =>
      a.next_followup &&
      a.next_followup <= today &&
      !["Rejected", "Withdrawn", "Ghosted", "Offer"].includes(a.status)
  ).length;

  const weekStart = startOfWeekIso();
  const appliedThisWeek = applications.filter(
    (a) => a.date_applied && a.date_applied >= weekStart && a.status !== "Saved"
  ).length;
  const goal = Math.max(1, parseInt(settings.weekly_goal || "10", 10));
  const goalPct = Math.min(100, Math.round((appliedThisWeek / goal) * 100));

  $("kpi-total").textContent = total;
  $("kpi-active").textContent = active;
  $("kpi-interviews").textContent = interviews;
  $("kpi-offers").textContent = offers;
  $("kpi-rate").textContent = `${rate}%`;
  $("kpi-followups").textContent = followupsDue;
  $("goal-progress-text").textContent = `${appliedThisWeek} / ${goal}`;
  $("goal-pct").textContent = `${goalPct}%`;
  $("goal-progress-bar").style.width = `${goalPct}%`;
}

function renderTable(list) {
  const tbody = $("table-body");
  const empty = $("table-empty");
  if (list.length === 0) {
    tbody.innerHTML = "";
    empty.classList.remove("hidden");
    return;
  }
  empty.classList.add("hidden");
  const today = todayIso();

  tbody.innerHTML = list
    .map((app) => {
      const isOverdue =
        app.next_followup &&
        app.next_followup <= today &&
        !["Rejected", "Withdrawn", "Ghosted", "Offer"].includes(app.status);

      const statusOptions = [
        "Saved",
        "Applied",
        "Screening",
        "Interview",
        "Offer",
        "Rejected",
        "Withdrawn",
        "Ghosted",
      ]
        .map(
          (s) =>
            `<option value="${s}" ${app.status === s ? "selected" : ""}>${s}</option>`
        )
        .join("");

      return `
        <tr>
          <td>
            <div class="company-cell">
              <span class="company-name">${escapeHtml(app.company)}</span>
              <span class="role-name">${escapeHtml(app.role)}</span>
            </div>
          </td>
          <td>
            ${
              canEdit()
                ? `<select class="status-select" data-id="${app.id}" onchange="quickStatusChange(${app.id}, this.value)">${statusOptions}</select>`
                : `<span class="badge">${escapeHtml(app.status)}</span>`
            }
          </td>
          <td><span class="badge prio-${escapeHtml(app.priority)}">${escapeHtml(app.priority)}</span></td>
          <td>${escapeHtml(app.work_mode || "-")}</td>
          <td>${escapeHtml(app.salary_range || "-")}</td>
          <td>${escapeHtml(app.date_applied || "-")}</td>
          <td>
            ${
              app.next_followup
                ? isOverdue
                  ? `<span class="overdue-badge">Due: ${escapeHtml(app.next_followup)}</span>`
                  : escapeHtml(app.next_followup)
                : "-"
            }
          </td>
          <td>${escapeHtml(app.resume_version || "-")}</td>
          <td>
            <button class="btn btn-ghost" onclick="openEditModal(${app.id})">Details</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

function renderKanban(list) {
  const board = $("kanban-board");
  board.innerHTML = KANBAN_STATUSES.map((colStatus) => {
    const cards = list.filter((a) => a.status === colStatus);
    const cardsHtml = cards
      .map(
        (app) => `
        <div class="kanban-card" draggable="${canEdit() ? "true" : "false"}" data-id="${app.id}" onclick="openEditModal(${app.id})">
          <div class="kanban-card-title">${escapeHtml(app.company)}</div>
          <div class="kanban-card-sub">${escapeHtml(app.role)}</div>
          <div class="kanban-card-meta">
            <span class="badge prio-${escapeHtml(app.priority)}">${escapeHtml(app.priority)}</span>
            <span>${escapeHtml(app.work_mode || "")}</span>
          </div>
        </div>
      `
      )
      .join("");

    return `
      <div class="kanban-col" data-status="${colStatus}">
        <div class="kanban-col-header">
          <span>${colStatus}</span>
          <span class="muted">${cards.length}</span>
        </div>
        <div class="kanban-cards">${cardsHtml}</div>
      </div>
    `;
  }).join("");

  board.querySelectorAll(".kanban-card").forEach((card) => {
    card.addEventListener("dragstart", (e) => {
      e.dataTransfer.setData("text/plain", card.dataset.id);
    });
  });

  board.querySelectorAll(".kanban-col").forEach((col) => {
    col.addEventListener("dragover", (e) => {
      e.preventDefault();
      col.classList.add("drag-over");
    });
    col.addEventListener("dragleave", () => col.classList.remove("drag-over"));
    col.addEventListener("drop", async (e) => {
      e.preventDefault();
      col.classList.remove("drag-over");
      const id = Number(e.dataTransfer.getData("text/plain"));
      const newStatus = col.dataset.status;
      if (id && newStatus) {
        await quickStatusChange(id, newStatus);
      }
    });
  });
}

function renderBarList(containerId, items, total) {
  const el = $(containerId);
  if (items.length === 0) {
    el.innerHTML = `<p class="muted">No data yet.</p>`;
    return;
  }
  el.innerHTML = items
    .map(([label, count]) => {
      const pct = total > 0 ? Math.round((count / total) * 100) : 0;
      return `
        <div>
          <div class="chart-row-label">
            <span>${escapeHtml(label)}</span>
            <span>${count} (${pct}%)</span>
          </div>
          <div class="chart-bar-bg">
            <div class="chart-bar-fill" style="width:${pct}%"></div>
          </div>
        </div>
      `;
    })
    .join("");
}

function renderAnalytics() {
  const applied = applications.filter((a) => a.status !== "Saved").length;
  const screening = applications.filter((a) =>
    ["Screening", "Interview", "Offer"].includes(a.status)
  ).length;
  const interview = applications.filter((a) =>
    ["Interview", "Offer"].includes(a.status)
  ).length;
  const offer = applications.filter((a) => a.status === "Offer").length;

  renderBarList(
    "analytics-funnel",
    [
      ["Applied", applied],
      ["Screening+", screening],
      ["Interview+", interview],
      ["Offer", offer],
    ],
    Math.max(1, applied)
  );

  const sourceCounts = {};
  const modeCounts = {};
  const skillCounts = {};
  applications.forEach((a) => {
    const src = a.source || "Other";
    sourceCounts[src] = (sourceCounts[src] || 0) + 1;
    const mode = a.work_mode || "Unknown";
    modeCounts[mode] = (modeCounts[mode] || 0) + 1;
    (a.skills || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .forEach((s) => {
        skillCounts[s] = (skillCounts[s] || 0) + 1;
      });
  });

  renderBarList("analytics-sources", Object.entries(sourceCounts), applications.length);
  renderBarList("analytics-modes", Object.entries(modeCounts), applications.length);

  const sortedSkills = Object.entries(skillCounts).sort((a, b) => b[1] - a[1]);
  $("analytics-skills").innerHTML =
    sortedSkills.length > 0
      ? sortedSkills
          .map(([skill, count]) => `<span class="skill-tag">${escapeHtml(skill)} (${count})</span>`)
          .join("")
      : `<p class="muted">Add comma-separated skills to your applications to see top requested skills.</p>`;
}

function renderTemplatesAndOffers() {
  const offers = applications.filter((a) => a.status === "Offer");
  const offerEl = $("offer-comparison");
  if (offers.length === 0) {
    offerEl.innerHTML = `<div class="empty-state">No applications in <strong>Offer</strong> status yet.</div>`;
  } else {
    offerEl.innerHTML = `
      <table>
        <thead>
          <tr>
            <th>Company</th>
            <th>Base</th>
            <th>Bonus</th>
            <th>Equity/yr</th>
            <th>Total Comp</th>
            <th>PTO</th>
            <th>Mode</th>
          </tr>
        </thead>
        <tbody>
          ${offers
            .map((o) => {
              const total = (o.base_salary || 0) + (o.bonus || 0) + (o.equity || 0);
              return `
                <tr>
                  <td><strong>${escapeHtml(o.company)}</strong><br><span class="muted">${escapeHtml(o.role)}</span></td>
                  <td>$${(o.base_salary || 0).toLocaleString()}</td>
                  <td>$${(o.bonus || 0).toLocaleString()}</td>
                  <td>$${(o.equity || 0).toLocaleString()}</td>
                  <td><strong class="accent-green">$${total.toLocaleString()}</strong></td>
                  <td>${o.pto_days || 0}d</td>
                  <td>${escapeHtml(o.work_mode)}</td>
                </tr>
              `;
            })
            .join("")}
        </tbody>
      </table>
    `;
  }

  $("templates-list").innerHTML = OUTREACH_TEMPLATES.map(
    (t, idx) => `
      <div class="template-card">
        <div class="template-header">
          <strong>${escapeHtml(t.title)}</strong>
          <button class="btn btn-secondary" onclick="copyTemplate(${idx})">Copy</button>
        </div>
        <pre class="template-body">${escapeHtml(t.body)}</pre>
      </div>
    `
  ).join("");
}

window.copyTemplate = async function (idx) {
  const text = OUTREACH_TEMPLATES[idx].body;
  await navigator.clipboard.writeText(text);
  showToast("Template copied to clipboard");
};

function renderAll() {
  const filtered = getFilteredApps();
  renderKPIs();
  renderTable(filtered);
  renderKanban(filtered);
  renderAnalytics();
  renderTemplatesAndOffers();
}

window.quickStatusChange = async function (id, status) {
  try {
    const updated = await api(`/api/applications/${id}`, {
      method: "PUT",
      body: JSON.stringify({ status }),
    });
    const idx = applications.findIndex((a) => a.id === id);
    if (idx !== -1) applications[idx] = updated;
    renderAll();
    showToast(`Moved to ${status}`);
  } catch (err) {
    showToast(err.message);
  }
};

function checkDuplicate() {
  if (editingAppId) {
    $("duplicate-warning").classList.add("hidden");
    return;
  }
  const c = $("field-company").value.trim().toLowerCase();
  const r = $("field-role").value.trim().toLowerCase();
  const dup = c && r && applications.some((a) => a.company.toLowerCase() === c && a.role.toLowerCase() === r);
  $("duplicate-warning").classList.toggle("hidden", !dup);
}

function openNewModal() {
  if (!canEdit()) return;
  editingAppId = null;
  $("modal-title").textContent = "New Application";
  $("app-form").reset();
  $("app-form")
    .querySelectorAll("input, select, textarea")
    .forEach((el) => {
      el.disabled = false;
    });
  $("app-form").querySelector('button[type="submit"]').classList.remove("hidden");
  $("app-form").querySelectorAll(".inline-add").forEach((el) => el.classList.remove("hidden"));
  $("field-id").value = "";
  $("field-status").value = "Applied";
  $("field-priority").value = "Medium";
  $("field-work-mode").value = "Remote";
  $("field-date-applied").value = todayIso();
  $("edit-extras").classList.add("hidden");
  $("btn-delete-app").classList.add("hidden");
  $("duplicate-warning").classList.add("hidden");
  $("app-modal").classList.remove("hidden");
  $("field-company").focus();
}

window.openEditModal = function (id) {
  const app = applications.find((a) => a.id === id);
  if (!app) return;
  editingAppId = id;
  $("modal-title").textContent = `${app.company} — ${app.role}`;
  $("field-id").value = app.id;
  $("field-company").value = app.company || "";
  $("field-role").value = app.role || "";
  $("field-status").value = app.status || "Applied";
  $("field-priority").value = app.priority || "Medium";
  $("field-url").value = app.url || "";
  $("field-location").value = app.location || "";
  $("field-work-mode").value = app.work_mode || "Remote";
  $("field-source").value = app.source || "LinkedIn";
  $("field-salary-range").value = app.salary_range || "";
  $("field-date-applied").value = app.date_applied || "";
  $("field-next-followup").value = app.next_followup || "";
  $("field-resume-version").value = app.resume_version || "";
  $("field-cover-letter").value = app.cover_letter || "";
  $("field-skills").value = app.skills || "";
  $("field-base-salary").value = app.base_salary || "";
  $("field-bonus").value = app.bonus || "";
  $("field-equity").value = app.equity || "";
  $("field-pto-days").value = app.pto_days || "";
  $("field-contact-name").value = app.contact_name || "";
  $("field-contact-email").value = app.contact_email || "";
  $("field-contact-linkedin").value = app.contact_linkedin || "";
  $("field-is-referral").checked = Boolean(app.is_referral);
  $("field-job-description").value = app.job_description || "";
  $("field-notes").value = app.notes || "";

  renderModalExtras(app);
  const editable = canEdit();
  $("app-form")
    .querySelectorAll("input, select, textarea")
    .forEach((el) => {
      el.disabled = !editable;
    });
  $("app-form").querySelector('button[type="submit"]').classList.toggle("hidden", !editable);
  $("app-form").querySelectorAll(".inline-add").forEach((el) => el.classList.toggle("hidden", !editable));
  $("edit-extras").classList.remove("hidden");
  $("btn-delete-app").classList.toggle("hidden", !editable);
  $("duplicate-warning").classList.add("hidden");
  $("app-modal").classList.remove("hidden");
};

function renderModalExtras(app) {
  $("rounds-list").innerHTML = (app.rounds || [])
    .map(
      (r) => `
      <div class="round-item">
        <div>
          <strong>${escapeHtml(r.round_type)}</strong>
          ${r.round_date ? ` · ${escapeHtml(r.round_date)}` : ""}
          ${r.interviewer ? ` · w/ ${escapeHtml(r.interviewer)}` : ""}
          ${r.notes ? `<div class="muted">${escapeHtml(r.notes)}</div>` : ""}
        </div>
        ${canEdit() ? `<button type="button" class="btn btn-danger" onclick="deleteRound(${r.id})">Remove</button>` : ""}
      </div>
    `
    )
    .join("");

  $("logs-list").innerHTML = (app.logs || [])
    .map((l) => `<li><strong>${escapeHtml(l.created_at)}:</strong> ${escapeHtml(l.message)}</li>`)
    .join("");
}

window.deleteRound = async function (roundId) {
  await api(`/api/rounds/${roundId}`, { method: "DELETE" });
  await loadData();
  const updated = applications.find((a) => a.id === editingAppId);
  if (updated) renderModalExtras(updated);
  showToast("Round removed");
};

function closeModal() {
  $("app-modal").classList.add("hidden");
}

function switchView(view) {
  currentView = view;
  document.querySelectorAll(".tab").forEach((t) => {
    t.classList.toggle("active", t.dataset.view === view);
  });
  document.querySelectorAll(".view").forEach((v) => {
    v.classList.toggle("active", v.id === `view-${view}`);
  });
  $("filter-bar").classList.toggle("hidden", view === "analytics" || view === "templates");
}

function setupEvents() {
  document.querySelectorAll(".tab").forEach((t) =>
    t.addEventListener("click", () => switchView(t.dataset.view))
  );

  ["search-input", "filter-status", "filter-mode", "filter-priority", "sort-by"].forEach((id) =>
    $(id).addEventListener("input", renderAll)
  );

  $("btn-auth").addEventListener("click", async () => {
    if (authState.is_admin) {
      adminToken = "";
      localStorage.removeItem("jt_admin_token");
      await loadData();
      showToast("Switched to Read-Only mode");
      return;
    }
    const password = prompt("Enter Admin Password to unlock editing:");
    if (!password) return;
    try {
      const res = await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ password }),
      });
      adminToken = res.token || "";
      localStorage.setItem("jt_admin_token", adminToken);
      await loadData();
      showToast("Admin mode unlocked");
    } catch (err) {
      showToast(err.message);
    }
  });

  $("btn-new-app").addEventListener("click", openNewModal);
  $("btn-close-modal").addEventListener("click", closeModal);
  $("btn-cancel-modal").addEventListener("click", closeModal);
  $("field-company").addEventListener("input", checkDuplicate);
  $("field-role").addEventListener("input", checkDuplicate);

  $("app-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      company: $("field-company").value.trim(),
      role: $("field-role").value.trim(),
      status: $("field-status").value,
      priority: $("field-priority").value,
      url: $("field-url").value.trim(),
      location: $("field-location").value.trim(),
      work_mode: $("field-work-mode").value,
      source: $("field-source").value,
      salary_range: $("field-salary-range").value.trim(),
      date_applied: $("field-date-applied").value,
      next_followup: $("field-next-followup").value,
      resume_version: $("field-resume-version").value.trim(),
      cover_letter: $("field-cover-letter").value.trim(),
      skills: $("field-skills").value.trim(),
      base_salary: $("field-base-salary").value || 0,
      bonus: $("field-bonus").value || 0,
      equity: $("field-equity").value || 0,
      pto_days: $("field-pto-days").value || 0,
      contact_name: $("field-contact-name").value.trim(),
      contact_email: $("field-contact-email").value.trim(),
      contact_linkedin: $("field-contact-linkedin").value.trim(),
      is_referral: $("field-is-referral").checked ? 1 : 0,
      job_description: $("field-job-description").value.trim(),
      notes: $("field-notes").value.trim(),
    };

    try {
      if (editingAppId) {
        await api(`/api/applications/${editingAppId}`, {
          method: "PUT",
          body: JSON.stringify(payload),
        });
        showToast("Application updated");
      } else {
        await api("/api/applications", {
          method: "POST",
          body: JSON.stringify(payload),
        });
        showToast("Application added");
      }
      closeModal();
      await loadData();
    } catch (err) {
      showToast(err.message);
    }
  });

  $("btn-delete-app").addEventListener("click", async () => {
    if (!editingAppId) return;
    if (!confirm("Delete this application permanently?")) return;
    await api(`/api/applications/${editingAppId}`, { method: "DELETE" });
    closeModal();
    await loadData();
    showToast("Application deleted");
  });

  $("btn-add-round").addEventListener("click", async () => {
    const round_type = $("new-round-type").value.trim();
    if (!round_type || !editingAppId) return;
    const updated = await api(`/api/applications/${editingAppId}/rounds`, {
      method: "POST",
      body: JSON.stringify({
        round_type,
        round_date: $("new-round-date").value,
        interviewer: $("new-round-interviewer").value.trim(),
        notes: $("new-round-notes").value.trim(),
      }),
    });
    $("new-round-type").value = "";
    $("new-round-date").value = "";
    $("new-round-interviewer").value = "";
    $("new-round-notes").value = "";
    await loadData();
    renderModalExtras(updated);
    showToast("Interview round added");
  });

  $("btn-add-log").addEventListener("click", async () => {
    const message = $("new-log-msg").value.trim();
    if (!message || !editingAppId) return;
    const updated = await api(`/api/applications/${editingAppId}/notes`, {
      method: "POST",
      body: JSON.stringify({ message }),
    });
    $("new-log-msg").value = "";
    await loadData();
    renderModalExtras(updated);
    showToast("Note logged");
  });

  $("btn-edit-goal").addEventListener("click", async () => {
    const val = prompt("Weekly application goal:", settings.weekly_goal || "10");
    if (!val || isNaN(Number(val))) return;
    settings = await api("/api/settings", {
      method: "PUT",
      body: JSON.stringify({ weekly_goal: String(Math.max(1, parseInt(val, 10))) }),
    });
    renderKPIs();
    showToast("Weekly goal updated");
  });

  $("btn-theme").addEventListener("click", () => {
    const root = document.documentElement;
    const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
    root.setAttribute("data-theme", next);
    localStorage.setItem("jt_theme", next);
  });

  $("btn-export-csv").addEventListener("click", () => {
    window.location.href = "/api/export/csv";
  });

  $("btn-export-json").addEventListener("click", () => {
    window.location.href = "/api/export/json";
  });

  $("input-import-json").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    try {
      const text = await file.text();
      const json = JSON.parse(text);
      const res = await api("/api/import/json", {
        method: "POST",
        body: JSON.stringify(json),
      });
      await loadData();
      showToast(`Imported ${res.imported} application(s)`);
    } catch (err) {
      showToast("Import failed: invalid JSON");
    }
    e.target.value = "";
  });

  document.addEventListener("keydown", (e) => {
    const tag = document.activeElement?.tagName;
    const isTyping = ["INPUT", "TEXTAREA", "SELECT"].includes(tag);
    if (e.key === "Escape") {
      closeModal();
    } else if (!isTyping && (e.key === "n" || e.key === "N")) {
      e.preventDefault();
      openNewModal();
    } else if (!isTyping && e.key === "/") {
      e.preventDefault();
      $("search-input").focus();
    }
  });
}

(function init() {
  const savedTheme = localStorage.getItem("jt_theme");
  if (savedTheme) document.documentElement.setAttribute("data-theme", savedTheme);
  setupEvents();
  loadData();
})();
