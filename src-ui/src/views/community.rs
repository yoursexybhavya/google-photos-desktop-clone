use leptos::prelude::*;
use serde::Deserialize;
use wasm_bindgen_futures::spawn_local;

use crate::icons::Icon;
use crate::models::{
    BugAttachmentSelection, BugEmailValidationResult, BugListResponse, BugSubmitResult,
    PublicBugItem, SupportConfig, SupportTier,
};
use crate::tauri::{tauri_call, tauri_invoke};

fn fallback_support_config() -> SupportConfig {
    SupportConfig {
        creator_name: "Krishna Jangid".to_string(),
        bmc_slug: "fotosk".to_string(),
        bmc_url: "https://buymeacoffee.com/fotosk".to_string(),
        upi_id: Some("krishnajangid@upi".to_string()),
        upi_pay_base: None,
        tiers: vec![
            SupportTier { id: "coffee-1".into(), label: "1 Coffee".into(), coffees: 1, approx_usd: 3, approx_inr: 250 },
            SupportTier { id: "coffee-3".into(), label: "3 Coffees".into(), coffees: 3, approx_usd: 9, approx_inr: 750 },
            SupportTier { id: "coffee-5".into(), label: "5 Coffees".into(), coffees: 5, approx_usd: 15, approx_inr: 1250 },
        ],
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PickedBugAttachRes {
    #[serde(default)]
    files: Vec<BugAttachmentSelection>,
}

#[component]
pub fn BugReportsView() -> impl IntoView {
    let tab = RwSignal::new("browse");
    let bugs = RwSignal::new(Vec::<PublicBugItem>::new());
    let loading = RwSignal::new(true);
    let filter_q = RwSignal::new(String::new());
    let filter_st = RwSignal::new("all".to_string());
    let otp_required = RwSignal::new(false);

    let name = RwSignal::new(String::new());
    let email = RwSignal::new(String::new());
    let email_check = RwSignal::new(None::<BugEmailValidationResult>);
    let otp_token = RwSignal::new(None::<serde_json::Value>);
    let otp_code = RwSignal::new(String::new());
    let verified_token = RwSignal::new(None::<serde_json::Value>);
    let title = RwSignal::new(String::new());
    let category = RwSignal::new("ui".to_string());
    let severity = RwSignal::new("medium".to_string());
    let description = RwSignal::new(String::new());
    let attachments = RwSignal::new(Vec::<BugAttachmentSelection>::new());
    let note = RwSignal::new(None::<(bool, String)>);
    let submitting = RwSignal::new(false);

    let refresh_bugs = move || {
        let q = filter_q.get_untracked();
        let st = filter_st.get_untracked();
        loading.set(true);
        spawn_local(async move {
            if let Ok(res) = tauri_invoke::<_, BugListResponse>(
                "bugs_list",
                &serde_json::json!({ "query": q, "status": st }),
            )
            .await
            {
                let _ = otp_required.try_set(res.otp_required);
                let _ = bugs.try_set(res.bugs);
            }
            let _ = loading.try_set(false);
        });
    };

    Effect::new(move |_| refresh_bugs());

    view! {
        <div class="page-scroll">
            <div class="page-head">
                <div>
                    <h2>"Bug Reports"</h2>
                    <div class="muted">"Browse known issues or report a verified bug with screenshots/videos"</div>
                </div>
            </div>

            <div class="bugs-view" data-testid="bug-reports-view">
                <div class="bugs-tabs-bar">
                    <div class="seg-control">
                        <button type="button" data-testid="bugs-tab-browse" class=move || if tab.get() == "browse" { "seg-btn is-active" } else { "seg-btn" } on:click=move |_| tab.set("browse")>
                            {move || format!("Known Bugs ({})", bugs.get().len())}
                        </button>
                        <button type="button" data-testid="bugs-tab-report" class=move || if tab.get() == "report" { "seg-btn is-active" } else { "seg-btn" } on:click=move |_| tab.set("report")>
                            "Report a Bug"
                        </button>
                    </div>
                    <button type="button" class="btn btn-sm" on:click=move |_| refresh_bugs()>
                        <Icon name="refresh" size=14 />"Refresh"
                    </button>
                </div>

                {move || if tab.get() == "browse" {
                    view! {
                        <section class="bugs-browse-section" data-testid="bugs-browse-panel">
                            <div class="bugs-filter-row">
                                <input
                                    type="search"
                                    data-testid="bugs-filter-input"
                                    class="input"
                                    placeholder="Search reported bugs by title, ID, category…"
                                    prop:value=move || filter_q.get()
                                    on:input=move |ev| { filter_q.set(event_target_value(&ev)); refresh_bugs(); }
                                />
                                <div class="seg-control">
                                    {["all", "open", "investigating", "fixed"].into_iter().map(|s| {
                                        let s1 = s.to_string();
                                        let s2 = s.to_string();
                                        view! {
                                            <button type="button" class=move || if filter_st.get() == s1 { "seg-btn is-active" } else { "seg-btn" } on:click=move |_| { filter_st.set(s2.clone()); refresh_bugs(); }>{s}</button>
                                        }
                                    }).collect_view()}
                                </div>
                            </div>
                            {move || if loading.get() {
                                view! { <div class="empty-state">"Loading reported bugs…"</div> }.into_any()
                            } else if bugs.get().is_empty() {
                                view! { <div class="empty-state">"No matching bugs logged."</div> }.into_any()
                            } else {
                                view! {
                                    <div style="display:flex;flex-direction:column;gap:10px">
                                        {bugs.get().into_iter().map(|b| view! {
                                            <div class="drive-card">
                                                <div class="dc-main">
                                                    <div class="dc-title">
                                                        <b>{b.title}</b>
                                                        <span class="status-line online">{b.status}</span>
                                                        <span class="muted code" style="font-size:11px">{b.category}</span>
                                                    </div>
                                                    <div class="dc-sub">{b.summary}</div>
                                                </div>
                                            </div>
                                        }).collect_view()}
                                    </div>
                                }.into_any()
                            }}
                        </section>
                    }.into_any()
                } else {
                    view! {
                        <form
                            style="display:flex;flex-direction:column;gap:12px;max-width:680px"
                            on:submit=move |ev| {
                                ev.prevent_default();
                                let em = email.get_untracked().trim().to_string();
                                let t = title.get_untracked().trim().to_string();
                                let d = description.get_untracked().trim().to_string();
                                if em.is_empty() || !em.contains('@') || t.len() < 4 || d.len() < 10 {
                                    note.set(Some((false, "Enter a valid non-disposable email, title, and description.".to_string())));
                                    return;
                                }
                                submitting.set(true);
                                let payload = serde_json::json!({
                                    "name": name.get_untracked(),
                                    "email": em,
                                    "title": t,
                                    "description": d,
                                    "category": category.get_untracked(),
                                    "severity": severity.get_untracked(),
                                    "includeDiagnostics": true,
                                    "verifiedEmailToken": verified_token.get_untracked(),
                                    "attachments": attachments.get_untracked(),
                                });
                                spawn_local(async move {
                                    if let Ok(res) = tauri_invoke::<_, BugSubmitResult>("bugs_submit", &serde_json::json!({ "input": payload })).await {
                                        if res.ok {
                                            note.set(Some((true, format!("Bug submitted ({})", res.bug_id.unwrap_or_default()))));
                                            title.set(String::new());
                                            description.set(String::new());
                                            attachments.set(Vec::new());
                                            refresh_bugs();
                                        } else {
                                            note.set(Some((false, res.reason.unwrap_or_else(|| "Submission failed".to_string()))));
                                        }
                                    }
                                    submitting.set(false);
                                });
                            }
                        >
                            {move || note.get().map(|(ok, msg)| view! { <div class=if ok { "note good" } else { "note error" }>{msg}</div> })}
                            <input type="text" class="input" placeholder="Your name (optional)" prop:value=move || name.get() on:input=move |ev| name.set(event_target_value(&ev)) />
                            <div style="display:flex;gap:8px">
                                <input type="email" class="input" placeholder="Your email (temp/disposable domains blocked)…" prop:value=move || email.get() on:input=move |ev| email.set(event_target_value(&ev)) />
                                <button type="button" class="btn btn-sm" on:click=move |_| {
                                    let em = email.get_untracked();
                                    spawn_local(async move {
                                        if let Ok(r) = tauri_invoke::<_, BugEmailValidationResult>("bugs_validate_email", &serde_json::json!({ "email": em })).await {
                                            if let Some(o) = r.otp_required { otp_required.set(o); }
                                            email_check.set(Some(r));
                                        }
                                    });
                                }>"Verify Email"</button>
                                {move || otp_required.get().then(|| view! {
                                    <button type="button" class="btn btn-sm btn-accent-ghost" on:click=move |_| {
                                        let em = email.get_untracked();
                                        spawn_local(async move {
                                            if let Ok(v) = tauri_invoke::<_, serde_json::Value>("bugs_request_otp", &serde_json::json!({ "email": em })).await {
                                                if let Some(tok) = v.get("otpToken") { otp_token.set(Some(tok.clone())); }
                                            }
                                        });
                                    }>"Send Code"</button>
                                })}
                            </div>
                            {move || email_check.get().map(|ec| view! {
                                <div class=if ec.ok { "note good" } else { "note error" }>{ec.reason.unwrap_or_else(|| if ec.ok { "Email accepted".to_string() } else { "Rejected".to_string() })}</div>
                            })}
                            {move || otp_token.get().map(|tok| view! {
                                <div style="display:flex;gap:8px">
                                    <input type="text" class="input" placeholder="Enter 6-digit code…" prop:value=move || otp_code.get() on:input=move |ev| otp_code.set(event_target_value(&ev)) />
                                    <button type="button" class="btn btn-sm btn-primary" on:click=move |_| {
                                        let em = email.get_untracked();
                                        let c = otp_code.get_untracked();
                                        let t = tok.clone();
                                        spawn_local(async move {
                                            if let Ok(r) = tauri_invoke::<_, serde_json::Value>("bugs_verify_otp", &serde_json::json!({ "email": em, "code": c, "otpToken": t })).await {
                                                if r.get("ok").and_then(|x| x.as_bool()).unwrap_or(false) {
                                                    verified_token.set(r.get("verifiedEmailToken").cloned());
                                                    note.set(Some((true, "Email verified!".to_string())));
                                                }
                                            }
                                        });
                                    }>"Confirm Code"</button>
                                </div>
                            })}
                            <input type="text" class="input" placeholder="Short bug title…" prop:value=move || title.get() on:input=move |ev| title.set(event_target_value(&ev)) />
                            <div style="display:flex;gap:8px">
                                <select class="select" prop:value=move || category.get() on:change=move |ev| category.set(event_target_value(&ev))>
                                    <option value="ui">"UI & Layout"</option>
                                    <option value="places">"Places & Globe"</option>
                                    <option value="people">"People & Faces"</option>
                                    <option value="drives">"Drives & Import"</option>
                                    <option value="performance">"Performance"</option>
                                </select>
                                <select class="select" prop:value=move || severity.get() on:change=move |ev| severity.set(event_target_value(&ev))>
                                    <option value="low">"Low"</option>
                                    <option value="medium">"Medium"</option>
                                    <option value="high">"High"</option>
                                </select>
                                <button type="button" class="btn btn-sm" on:click=move |_| spawn_local(async move {
                                    if let Ok(r) = tauri_call::<PickedBugAttachRes>("bugs_pick_attachments").await {
                                        attachments.update(|list| { list.extend(r.files); list.truncate(4); });
                                    }
                                })><Icon name="plus" size=13 />{move || format!("Attach Photos/Videos ({})", attachments.get().len())}</button>
                            </div>
                            <textarea class="input" rows="4" placeholder="Steps to reproduce…" prop:value=move || description.get() on:input=move |ev| description.set(event_target_value(&ev)) />
                            <button type="submit" class="btn btn-primary" style="align-self:flex-start" disabled=move || submitting.get()>
                                {move || if submitting.get() { "Submitting…" } else { "Submit Bug Report" }}
                            </button>
                        </form>
                    }.into_any()
                }}
            </div>
        </div>
    }
}

#[component]
pub fn SupportView() -> impl IntoView {
    let config = RwSignal::new(fallback_support_config());
    let selected_tier = RwSignal::new("coffee-1".to_string());
    let copied = RwSignal::new(false);

    Effect::new(move |_| {
        spawn_local(async move {
            if let Ok(c) = tauri_call::<SupportConfig>("support_get_config").await {
                if !c.bmc_url.is_empty() {
                    let _ = config.try_set(c);
                }
            }
        });
    });

    view! {
        <div class="page-scroll">
            <div class="support-view" data-testid="support-view">
                <div class="support-layout">
                    <section class="support-hero-card">
                        <div class="support-visual-banner">
                            <img src="./assets/bmc-coffee-studio.jpg" alt="FOTOSK Darkroom Studio" />
                            <div class="support-banner-scrim">
                                <span class="support-banner-badge">
                                    <Icon name="coffee" size=13 />
                                    {move || format!("{} · FOTOSK Creator", config.get().creator_name)}
                                </span>
                                <span class="support-banner-badge">"100% Local & Open Source"</span>
                            </div>
                        </div>

                        <div class="support-header-row">
                            <div class="support-icon-badge"><Icon name="coffee" size=22 /></div>
                            <div>
                                <h2>{move || format!("Support FOTOSK & {}", config.get().creator_name)}</h2>
                                <p class="muted">"FOTOSK stays free, open source, and 100% offline with zero subscriptions."</p>
                            </div>
                        </div>

                        <div class="support-tiers-row" role="radiogroup">
                            {move || config.get().tiers.into_iter().map(|t| {
                                let tid = t.id.clone();
                                let tid2 = t.id.clone();
                                view! {
                                    <button
                                        type="button"
                                        data-testid=format!("support-tier-{}", t.id)
                                        class=move || if selected_tier.get() == tid2 { "support-tier-btn is-active" } else { "support-tier-btn" }
                                        on:click=move |_| selected_tier.set(tid.clone())
                                    >
                                        <div class="tier-top-row"><span class="tier-title">{t.label}</span></div>
                                        <span class="tier-price tnum">{format!("~${} · ₹{}", t.approx_usd, t.approx_inr)}</span>
                                    </button>
                                }
                            }).collect_view()}
                        </div>

                        <div class="support-actions-row">
                            <button type="button" data-testid="support-open-bmc-btn" class="btn btn-primary" on:click=move |_| {
                                let u = config.get_untracked().bmc_url;
                                spawn_local(async move { let _ = tauri_invoke::<_, serde_json::Value>("app_open_external_url", &serde_json::json!({ "url": u })).await; });
                            }><Icon name="coffee" size=16 />"Buy on Buy Me a Coffee"</button>
                            <button type="button" data-testid="support-copy-link-btn" class="btn" on:click=move |_| {
                                let u = config.get_untracked().bmc_url;
                                spawn_local(async move {
                                    if crate::tauri::copy_text_clipboard(&u).await {
                                        copied.set(true);
                                    }
                                });
                            }><Icon name="copy" size=14 />{move || if copied.get() { "Copied Support URL" } else { "Copy Support URL" }}</button>
                            <button type="button" class="btn" on:click=move |_| spawn_local(async {
                                let _ = tauri_invoke::<_, serde_json::Value>("app_open_external_url", &serde_json::json!({ "url": "https://github.com/yoursexybhavya/google-photos-desktop-clone" })).await;
                            })><Icon name="star" size=14 />"Star on GitHub"</button>
                        </div>
                    </section>

                    <aside class="support-side-col">
                        <div class="support-side-card">
                            <h3>"Direct Links"</h3>
                            <div class="support-url-box tnum">
                                <span class="muted">"Buy Me a Coffee"</span>
                                <code data-testid="support-bmc-url">{move || config.get().bmc_url}</code>
                            </div>
                            {move || config.get().upi_id.map(|upi| view! {
                                <div class="support-url-box tnum">
                                    <span class="muted">"Direct 0% Fee UPI ID"</span>
                                    <code>{upi}</code>
                                </div>
                            })}
                        </div>
                    </aside>
                </div>
            </div>
        </div>
    }
}
