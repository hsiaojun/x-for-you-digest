/**
 * 本地网页版的单页 HTML（内联 CSS + 原生 JS，无构建步骤、无外部依赖）。
 * 页面只通过同源 /api/* 接口读数据、触发采集与汇总，不直接访问数据库。
 *
 * 安全：帖子正文来自网络，属于不可信数据。渲染前一律经 esc() 转义，
 * 链接只以 <a href> 形式展示（target=_blank + rel=noopener），不注入脚本。
 */

export function renderPage(): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>X For You · 今日归类</title>
<style>
  :root{--bg:#0f1115;--card:#171a21;--card2:#1d212a;--line:#272c36;--ink:#e6e9ef;--dim:#9aa4b2;--accent:#4c8dff;--ok:#3fb950;--warn:#d29922;--err:#f85149;}
  @media (prefers-color-scheme: light){:root{--bg:#f5f6f8;--card:#fff;--card2:#f0f2f5;--line:#e2e5ea;--ink:#1c2027;--dim:#5c6673;}}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;}
  header{position:sticky;top:0;z-index:10;display:flex;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between;padding:14px 20px;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:blur(8px);border-bottom:1px solid var(--line);}
  .brand{font-weight:700;font-size:16px;letter-spacing:.3px}
  .controls{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .controls label{color:var(--dim);font-size:13px;display:flex;gap:6px;align-items:center}
  input[type=date]{background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:8px;padding:6px 8px;font:inherit}
  button{font:inherit;cursor:pointer;border-radius:9px;border:1px solid transparent;padding:8px 14px;background:var(--accent);color:#fff;font-weight:600}
  button:disabled{opacity:.55;cursor:progress}
  button.ghost{background:var(--card);color:var(--ink);border-color:var(--line)}
  button.link{background:none;border:none;color:var(--accent);padding:4px 0;font-weight:600}
  main{max-width:980px;margin:0 auto;padding:20px}
  .status{margin:12px auto;max-width:980px;padding:10px 16px;border-radius:10px;background:var(--card);border:1px solid var(--line);color:var(--dim);font-size:14px}
  .status.busy{color:var(--warn)} .status.ok{color:var(--ok)} .status.err{color:var(--err)}
  .hidden{display:none!important}
  .summary-line{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 18px;margin-bottom:20px;font-size:15px}
  .cat{margin-bottom:26px}
  .cat h2{font-size:17px;margin:0 0 12px;display:flex;align-items:baseline;gap:10px}
  .cat .count{font-size:12px;color:var(--dim);font-weight:500}
  .topics{display:grid;grid-template-columns:1fr;gap:12px}
  @media(min-width:720px){.topics{grid-template-columns:1fr 1fr}}
  .topic{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;display:flex;flex-direction:column;gap:8px}
  .topic.read{opacity:.55;border-style:dashed}
  body.only-unread .topic.read{display:none}
  .badge.fav{border-color:var(--warn);color:var(--warn)}
  .topic h3{margin:0;font-size:15px;line-height:1.45;display:flex;gap:8px;align-items:flex-start;flex-wrap:wrap}
  .badge{font-size:11px;font-weight:600;color:var(--dim);border:1px solid var(--line);border-radius:999px;padding:1px 8px;white-space:nowrap}
  .meta{font-size:12.5px;color:var(--dim)}
  .p{display:inline-block;font-size:11px;font-weight:700;border-radius:6px;padding:0 6px;margin-right:4px}
  .p.new{background:color-mix(in srgb,var(--accent) 22%,transparent);color:var(--accent)}
  .p.hot{background:color-mix(in srgb,var(--warn) 22%,transparent);color:var(--warn)}
  .what{margin:0;color:var(--ink);opacity:.92;font-size:14px}
  .topic .link{align-self:flex-start;margin-top:2px}
  .loose{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:12px 16px}
  .loose summary{cursor:pointer;color:var(--dim);font-weight:600}
  .loose ul{margin:12px 0 0;padding:0 0 0 4px;list-style:none;display:flex;flex-direction:column;gap:8px}
  .loose li{display:flex;gap:10px;justify-content:space-between;align-items:center;font-size:14px}
  .loose-title{opacity:.9}
  .empty{color:var(--dim);text-align:center;padding:60px 0}
  .modal{position:fixed;inset:0;z-index:50;background:rgba(0,0,0,.55);display:flex;align-items:flex-start;justify-content:center;padding:40px 16px;overflow:auto}
  .modal-inner{position:relative;background:var(--bg);border:1px solid var(--line);border-radius:16px;max-width:760px;width:100%;padding:26px 26px 30px;box-shadow:0 24px 60px rgba(0,0,0,.4)}
  #modal-close{position:absolute;top:12px;right:14px;background:none;border:none;color:var(--dim);font-size:24px;line-height:1;padding:4px 8px}
  #modal-body h2{margin:0 30px 8px 0;font-size:18px}
  #modal-body h3{margin:20px 0 6px;font-size:14px;color:var(--dim)}
  #modal-body p{margin:0 0 6px}
  #modal-body ul{margin:6px 0;padding-left:20px}
  .post{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:10px 12px;margin:10px 0;font-size:14px}
  .post .pa{color:var(--dim);font-size:12.5px;margin-bottom:4px}
  .post .pt{white-space:pre-wrap;margin-bottom:6px}
  .post a{color:var(--accent);font-size:12.5px;word-break:break-all}
  .pact{margin-top:6px}
  .analysis{margin-top:10px;padding:10px 12px;border-radius:10px;background:var(--card2);border:1px solid var(--line);font-size:13.5px}
  .analysis h4{margin:0 0 6px;font-size:13px;color:var(--dim);font-weight:600}
  .analysis .note{color:var(--warn);font-size:12.5px;margin-bottom:6px}
  .reply{border-top:1px dashed var(--line);padding:8px 0 0;margin-top:8px;font-size:13px}
  .reply .ra{color:var(--dim);font-size:12px;margin-bottom:2px}
  .reply .rt{white-space:pre-wrap;margin-bottom:3px}
  .reply a{color:var(--accent);font-size:12px;word-break:break-all}
  .progress{margin:0 auto;max-width:980px;padding:6px 16px}
  .progress .bar{height:8px;border-radius:6px;background:var(--card2);overflow:hidden;border:1px solid var(--line)}
  .progress .bar-fill{height:100%;width:5%;background:var(--accent);transition:width .4s ease}
  .progress .bar-text{font-size:12.5px;color:var(--dim);margin-top:4px}
  .fb{display:flex;gap:8px;align-items:center;margin:8px 0;flex-wrap:wrap}
  .fb-count{font-size:12.5px;color:var(--dim)}
  .ask{display:flex;gap:8px;margin:6px 0 10px}
  .ask input{flex:1;background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:9px;padding:8px 10px;font:inherit}
  .pick{display:inline-flex;gap:6px;align-items:center;font-size:12.5px;color:var(--dim);margin-bottom:6px;cursor:pointer}
  .splitbar{margin:10px 0 2px}
  #seltool{position:fixed;z-index:80;display:flex;gap:4px;background:var(--card);border:1px solid var(--line);border-radius:10px;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,.35)}
  #seltool button{background:none;color:var(--ink);border:none;padding:5px 9px;font-size:13px;font-weight:600;border-radius:7px}
  #seltool button:hover{background:var(--card2)}
  #selpanel{position:fixed;z-index:81;right:20px;bottom:20px;width:340px;max-height:70vh;overflow:auto;background:var(--card);border:1px solid var(--line);border-radius:14px;padding:14px 16px;box-shadow:0 20px 50px rgba(0,0,0,.45);font-size:14px}
  .sp-head{display:flex;justify-content:space-between;gap:8px;align-items:flex-start;margin-bottom:8px;font-weight:700}
  #selpanel-close{background:none;border:none;color:var(--dim);font-size:20px;line-height:1}
  #selpanel-body .note{color:var(--warn);font-size:12.5px}
  #selpanel-body .links{display:flex;gap:10px;flex-wrap:wrap;margin-top:10px}
  #selpanel-body .ext{color:var(--accent);font-size:13px}
  @media(max-width:640px){
    header{padding:10px 12px;gap:8px;flex-wrap:wrap}
    header .brand{font-size:15px}
    header .controls{width:100%;justify-content:flex-start}
    main{padding:12px}
    .progress{padding:4px 12px}
    .modal{padding:12px 6px}
    .modal-inner{padding:18px 14px 22px;border-radius:12px}
    #selpanel{right:8px;left:8px;bottom:8px;width:auto;max-height:60vh}
    .ask{flex-direction:column}
    .ask input{width:100%}
    .fb{gap:6px}
  }
</style>
</head>
<body>
<header>
  <div class="brand">X For You · 今日归类</div>
  <div class="controls">
    <label>日期 <input id="date" type="date"></label>
    <button id="btn-capture">▶ 开始采集</button>
    <button id="btn-unread" class="ghost">👁 只看未读</button>
    <button id="btn-summary" class="ghost">📋 生成汇总</button>
    <button id="btn-reload" class="ghost">↻ 刷新</button>
  </div>
</header>
<div id="status" class="status hidden"></div>
<div id="progress" class="progress hidden"><div class="bar"><div class="bar-fill"></div></div><div class="bar-text"></div></div>
<main id="app"><div class="empty">加载中…</div></main>
<div id="modal" class="modal hidden">
  <div class="modal-inner">
    <button id="modal-close" aria-label="关闭">×</button>
    <div id="modal-body"></div>
  </div>
</div>
<div id="seltool" class="hidden">
  <button type="button" data-act="explain">💡 解释</button>
  <button type="button" data-act="chatgpt">ChatGPT</button>
  <button type="button" data-act="google">谷歌</button>
  <button type="button" data-act="copy">复制</button>
</div>
<div id="selpanel" class="hidden">
  <div class="sp-head"><span id="selpanel-term"></span><button id="selpanel-close" aria-label="关闭">×</button></div>
  <div id="selpanel-body"></div>
</div>
<script>
(function(){
  "use strict";
  var currentDate = null;
  var currentTopic = null;

  function $(id){ return document.getElementById(id); }

  function esc(value){
    var s = String(value == null ? "" : value);
    var out = "";
    for (var i = 0; i < s.length; i++){
      var c = s.charAt(i);
      var map = {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"};
      out += map[c] || c;
    }
    return out;
  }

  function setStatus(msg, kind){
    var el = $("status");
    if (!msg){ el.className = "status hidden"; el.textContent = ""; return; }
    el.className = "status " + (kind || "");
    el.textContent = msg;
  }

  function api(path, options){
    return fetch(path, options).then(function(res){
      if (!res.ok){
        return res.text().then(function(text){ throw new Error(text || ("HTTP " + res.status)); });
      }
      return res.json();
    });
  }

  function render(state){
    var html = "";
    html += '<div class="summary-line">' + esc(state.digest).replace(/\\n/g, "<br>") + "</div>";
    if (state.categories.length === 0 && state.loose.length === 0){
      html += '<div class="empty">这一天还没有分类数据。先点右上角「开始采集」。</div>';
    }
    for (var i = 0; i < state.categories.length; i++){ html += renderCategory(state.categories[i]); }
    if (state.loose.length){ html += renderLoose(state.loose); }
    $("app").innerHTML = html;
    bindLinks();
  }

  function renderCategory(cat){
    var html = '<section class="cat"><h2>' + esc(cat.name) +
      ' <span class="count">' + cat.topicCount + " 个话题 · 被推 " + cat.observation + " 次</span></h2><div class='topics'>";
    for (var i = 0; i < cat.topics.length; i++){ html += renderTopic(cat.topics[i]); }
    html += "</div></section>";
    return html;
  }

  function renderTopic(topic){
    var cls = "topic" + (topic.isRead ? " read" : "");
    var html = '<article class="' + cls + '"><h3>' + esc(topic.title) +
      ' <span class="badge">' + (topic.hasCard ? "已归纳" : "待归纳") + "</span>" +
      (topic.isFavorite ? ' <span class="badge fav">★ 收藏</span>' : "") +
      (topic.isRead ? ' <span class="badge">已读</span>' : "") + "</h3>";
    html += '<div class="meta">';
    if (topic.isNewToday) html += '<span class="p new">新</span>';
    if (topic.isSurgingToday) html += '<span class="p hot">发酵</span>';
    html += topic.postCount + " 帖 · 被推 " + topic.observationCount + " 次</div>";
    if (topic.whatItIs) html += '<p class="what">' + esc(topic.whatItIs) + "</p>";
    html += '<button class="link" data-id="' + topic.id + '">查看原文与详情 →</button></article>';
    return html;
  }

  function renderLoose(list){
    var html = '<details class="loose"><summary>零散单帖 · ' + list.length + ' 条</summary><ul>';
    for (var i = 0; i < list.length; i++){
      var t = list[i];
      html += '<li><span class="loose-title">' + esc(t.title) + '</span><button class="link" data-id="' + t.id + '">详情</button></li>';
    }
    html += "</ul></details>";
    return html;
  }

  function bindLinks(){
    var buttons = document.querySelectorAll("button.link[data-id]");
    for (var i = 0; i < buttons.length; i++){
      buttons[i].addEventListener("click", function(){ loadDetail(this.getAttribute("data-id")); });
    }
  }

  function loadState(date){
    setStatus("加载中…");
    var url = "/api/state" + (date ? ("?date=" + encodeURIComponent(date)) : "");
    api(url).then(function(state){
      currentDate = state.date;
      if (!$("date").value) $("date").value = state.date;
      render(state);
      setStatus("");
    }).catch(function(err){ setStatus("加载失败：" + err.message, "err"); });
  }

  function loadDetail(id){
    setStatus("加载话题详情…");
    api("/api/topic/" + encodeURIComponent(id)).then(function(topic){
      setStatus("");
      showDetail(topic);
    }).catch(function(err){ setStatus("打开详情失败：" + err.message, "err"); });
  }

  function showDetail(topic){
    currentTopic = topic;
    var html = "<h2>" + esc(topic.title) + "</h2>";
    html += '<div class="meta">' + esc(topic.category) + " · " + topic.postCount + " 帖 · 被推 " +
      topic.observationCount + " 次" + (topic.firstSeenAt ? (" · 首次 " + esc(String(topic.firstSeenAt).slice(0, 10))) : "") + "</div>";
    var fb = topic.feedback || { good: 0, mixed: 0 };
    html += '<div class="fb"><button class="ghost" type="button" data-fb="good">👍 归得对</button>' +
      '<button class="ghost" type="button" data-fb="mixed">👎 太杂了</button>' +
      '<span class="fb-count">👍 ' + fb.good + " · 👎 " + fb.mixed + "</span>" +
      '<button class="link research" type="button">🔎 去外网问这个话题</button></div>';
    var mk = topic.mark || { read: false, favorite: false };
    html += '<div class="fb">' +
      '<button class="ghost" type="button" data-mark="read">' + (mk.read ? "✓ 已读（点此取消）" : "标记已读") + "</button>" +
      '<button class="ghost" type="button" data-mark="favorite">' + (mk.favorite ? "★ 已收藏（点此取消）" : "☆ 收藏") + "</button></div>";
    if (topic.card && topic.card.whatItIs){
      html += "<h3>是什么</h3><p>" + esc(topic.card.whatItIs) + "</p>";
      if (topic.card.whyItMatters) html += "<h3>为什么值得看</h3><p>" + esc(topic.card.whyItMatters) + "</p>";
      if (topic.card.keyFacts && topic.card.keyFacts.length){
        html += "<h3>关键事实</h3><ul>";
        for (var i = 0; i < topic.card.keyFacts.length; i++){ html += "<li>" + esc(topic.card.keyFacts[i]) + "</li>"; }
        html += "</ul>";
      }
    }
    html += "<h3>相关帖子（" + topic.posts.length + " 条，含原始链接）</h3>";
    html += '<div class="splitbar"><button class="ghost" type="button" id="split-btn">拆分所选为新话题</button>' +
      '<span class="meta"> 勾选混进来的帖子后点此</span></div>';
    if (topic.posts.length === 0) html += '<p class="meta">没有可展示的帖子。</p>';
    for (var j = 0; j < topic.posts.length; j++){
      var p = topic.posts[j];
      html += '<div class="post" data-tweet="' + esc(p.tweetId) + '">';
      html += '<label class="pick"><input type="checkbox" class="pick-box" value="' + esc(p.tweetId) + '"> 拆出</label>';
      html += '<div class="pa">' + esc(p.author || "未知作者") +
        (p.seenCount > 1 ? (" · 看到 " + p.seenCount + " 次") : "") + "</div>";
      html += '<div class="pt">' + esc(p.text || "（无正文）") + "</div>";
      html += '<a href="' + esc(p.url) + '" target="_blank" rel="noopener noreferrer">' + esc(p.url) + "</a>";
      html += '<div class="pact"><button class="link analyze" type="button">💬 分析评论</button></div>';
      if (p.summary && p.summary.text){
        html += '<div class="analysis"><h4>评论区总结</h4><div>' + esc(p.summary.text).replace(/\\n/g, "<br>") + "</div></div>";
      } else {
        html += '<div class="analysis hidden"></div>';
      }
      html += "</div>";
    }
    html += "<h3>就这个话题提问</h3>";
    html += '<div class="ask"><input id="ask-input" placeholder="例如：这帮人在吵什么？对我有什么用？"><button class="ghost" type="button" id="ask-btn">提问</button></div>';
    html += '<div id="ask-answer" class="analysis hidden"></div>';
    showModal(html);
  }

  function showSummary(text){
    showModal("<h2>今日汇总</h2><p>" + esc(text).replace(/\\n/g, "<br>") + "</p>");
  }

  function showProgress(done, scrolls, secs, target){
    var bar = $("progress");
    if (!bar) return;
    bar.classList.remove("hidden");
    var pct = target > 0 ? Math.min(95, Math.round(done / target * 100)) : Math.min(95, scrolls * 2 + 5);
    if (pct < 5) pct = 5;
    bar.querySelector(".bar-fill").style.width = pct + "%";
    bar.querySelector(".bar-text").textContent = "已采 " + done + " 帖 · 滚动 " + scrolls + " 轮 · " + secs + "s";
  }

  function hideProgress(){ var bar = $("progress"); if (bar) bar.classList.add("hidden"); }

  function researchUrl(kind, q){
    var enc = encodeURIComponent(q);
    if (kind === "chatgpt") return "https://chatgpt.com/?q=" + enc;
    if (kind === "google") return "https://www.google.com/search?q=" + enc;
    if (kind === "perplexity") return "https://www.perplexity.ai/search?q=" + enc;
    if (kind === "gemini") return "https://gemini.google.com/app";
    return "";
  }

  function linkButtons(q){
    var kinds = [["chatgpt", "ChatGPT 查"], ["google", "谷歌查"], ["perplexity", "Perplexity"]];
    var html = "";
    for (var i = 0; i < kinds.length; i++){
      html += '<a class="ext" href="' + esc(researchUrl(kinds[i][0], q)) + '" target="_blank" rel="noopener noreferrer">' + kinds[i][1] + "</a>";
    }
    return html;
  }

  function openResearch(q){
    if (!q) return;
    window.open(researchUrl("chatgpt", q), "_blank", "noopener");
  }

  function sendFeedback(kind){
    if (!currentTopic) return;
    api("/api/topic/" + currentTopic.id + "/feedback", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ kind: kind }) }).then(function(res){
      setStatus(kind === "good" ? "已记录：归得对 👍" : "已记录：太杂了 👎，可勾选帖子拆分", "ok");
      if (res && res.feedback){
        var el = document.querySelector("#modal-body .fb-count");
        if (el) el.textContent = "👍 " + res.feedback.good + " · 👎 " + res.feedback.mixed;
      }
    }).catch(function(err){ setStatus("反馈失败：" + err.message, "err"); });
  }

  function setMark(kind){
    if (!currentTopic) return;
    var cur = currentTopic.mark || { read: false, favorite: false };
    var value = kind === "read" ? !cur.read : !cur.favorite;
    api("/api/topic/" + currentTopic.id + "/" + kind, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ value: value }) }).then(function(res){
      if (res && res.mark){
        currentTopic.mark = res.mark;
        var btns = document.querySelectorAll("#modal-body [data-mark]");
        for (var i = 0; i < btns.length; i++){
          var k = btns[i].getAttribute("data-mark");
          if (k === "read") btns[i].textContent = res.mark.read ? "✓ 已读（点此取消）" : "标记已读";
          else btns[i].textContent = res.mark.favorite ? "★ 已收藏（点此取消）" : "☆ 收藏";
        }
        setStatus(kind === "read" ? (res.mark.read ? "已标记为已读" : "已取消已读") : (res.mark.favorite ? "已收藏" : "已取消收藏"), "ok");
        loadState(currentDate);
      }
    }).catch(function(err){ setStatus("操作失败：" + err.message, "err"); });
  }

  function splitSelected(){
    if (!currentTopic) return;
    var boxes = document.querySelectorAll("#modal-body .pick-box:checked");
    var ids = [];
    for (var i = 0; i < boxes.length; i++) ids.push(boxes[i].value);
    if (!ids.length){ setStatus("先勾选要拆出去的帖子。", "warn"); return; }
    if (!window.confirm("确认把这 " + ids.length + " 条帖子拆成一个新话题？")) return;
    api("/api/topic/" + currentTopic.id + "/split", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ tweetIds: ids }) }).then(function(res){
      closeModal();
      setStatus("已拆分 " + (res && res.moved ? res.moved : 0) + " 条帖子为新话题。", "ok");
      loadState(currentDate);
    }).catch(function(err){ setStatus("拆分失败：" + err.message, "err"); });
  }

  function askQuestion(){
    if (!currentTopic) return;
    var input = $("ask-input");
    var q = input ? input.value.trim() : "";
    if (!q){ setStatus("请先输入问题。", "warn"); return; }
    var box = $("ask-answer");
    var btn = $("ask-btn");
    if (box){ box.classList.remove("hidden"); box.innerHTML = '<div class="note">正在思考…</div>'; }
    if (btn) btn.disabled = true;
    api("/api/topic/" + currentTopic.id + "/ask", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ question: q }) }).then(function(res){
      if (btn) btn.disabled = false;
      if (!box) return;
      box.innerHTML = res && res.answer
        ? ('<h4>回答</h4><div>' + esc(res.answer).replace(/\\n/g, "<br>") + "</div>")
        : ('<div class="note">' + esc((res && res.error) || "没有回答。") + "</div>");
    }).catch(function(err){
      if (btn) btn.disabled = false;
      if (box) box.innerHTML = '<div class="note">提问失败：' + esc(err.message) + "</div>";
    });
  }

  function openExplain(term){
    var panel = $("selpanel");
    if (!panel) return;
    panel.classList.remove("hidden");
    $("selpanel-term").textContent = term;
    var body = $("selpanel-body");
    body.innerHTML = '<div class="note">正在解释…</div>';
    api("/api/explain", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ term: term }) }).then(function(res){
      var html = "";
      if (res && res.explanation) html += "<div>" + esc(res.explanation).replace(/\\n/g, "<br>") + "</div>" + (res.cached ? '<div class="note">（缓存）</div>' : "");
      else html += '<div class="note">' + esc((res && res.error) || "没有结果。") + "</div>";
      html += '<div class="links">' + linkButtons(term) + "</div>";
      body.innerHTML = html;
    }).catch(function(err){ body.innerHTML = '<div class="note">解释失败：' + esc(err.message) + "</div>"; });
  }

  function hideSelTool(){ var t = $("seltool"); if (t) t.classList.add("hidden"); }

  function selectionInfo(){
    var sel = window.getSelection ? window.getSelection() : null;
    if (!sel || sel.rangeCount === 0) return null;
    var text = String(sel.toString() || "").trim();
    if (!text || text.length > 120) return null;
    var node = sel.anchorNode;
    var root = node ? (node.nodeType === 3 ? node.parentNode : node) : null;
    if (!root) return null;
    if (root.closest && root.closest("input,textarea,#seltool")) return null;
    var inApp = $("app") && $("app").contains(root);
    var inModal = $("modal-body") && $("modal-body").contains(root);
    if (!inApp && !inModal) return null;
    var rect = sel.getRangeAt(0).getBoundingClientRect();
    return { text: text, x: rect.left, y: rect.bottom };
  }

  function analyzeComments(btn){
    var post = btn.closest ? btn.closest(".post") : null;
    var box = post ? post.querySelector(".analysis") : null;
    var tweetId = post ? post.getAttribute("data-tweet") : null;
    if (!post || !box || !tweetId) return;
    var force = btn.getAttribute("data-force") === "1";
    btn.disabled = true;
    box.classList.remove("hidden");
    box.innerHTML = '<div class="note">正在打开该推文并读取评论，请稍候…</div>';
    api("/api/tweet/" + encodeURIComponent(tweetId) + "/analyze" + (force ? "?force=1" : ""), { method: "POST" }).then(function(res){
      btn.disabled = false;
      btn.setAttribute("data-force", "1");
      btn.textContent = "💬 重新分析";
      box.innerHTML = renderAnalysis(res);
    }).catch(function(err){
      btn.disabled = false;
      box.innerHTML = '<div class="note">分析失败：' + esc(err.message) + "</div>";
    });
  }

  function renderAnalysis(res){
    var html = "";
    if (res.summary) html += '<h4>评论区总结' + (res.cached ? "（缓存）" : "") + '</h4><div>' + esc(res.summary).replace(/\\n/g, "<br>") + "</div>";
    if (res.error) html += '<div class="note">' + esc(res.error) + "</div>";
    if (res.replies && res.replies.length){
      html += '<h4>读取到 ' + res.replies.length + ' 条回复</h4>';
      for (var i = 0; i < res.replies.length; i++){
        var r = res.replies[i];
        html += '<div class="reply"><div class="ra">' + esc(r.authorHandle ? ("@" + r.authorHandle) : (r.authorName || "未知作者")) + "</div>";
        html += '<div class="rt">' + esc(r.text) + "</div>";
        if (r.canonicalUrl) html += '<a href="' + esc(r.canonicalUrl) + '" target="_blank" rel="noopener noreferrer">' + esc(r.canonicalUrl) + "</a>";
        html += "</div>";
      }
    }
    if (!html) html = '<div class="note">没有内容。</div>';
    return html;
  }

  function showModal(innerHtml){
    $("modal-body").innerHTML = innerHtml;
    $("modal").classList.remove("hidden");
  }

  function closeModal(){ $("modal").classList.add("hidden"); $("modal-body").innerHTML = ""; }

  function runCapture(){
    var btn = $("btn-capture");
    btn.disabled = true;
    var started = Date.now();
    showProgress(0, 0, 0, 0);
    setStatus("正在打开浏览器并采集，请在弹出的窗口里保持登录…", "busy");
    var tick = setInterval(function(){
      api("/api/capture/status").then(function(st){
        var secs = Math.round((Date.now() - started) / 1000);
        var done = st && st.uniquePosts ? st.uniquePosts : 0;
        var scrolls = st && st.scrollCount ? st.scrollCount : 0;
        showProgress(done, scrolls, secs, st && st.target ? st.target : 0);
        setStatus((st && st.running ? "正在采集" : "正在收尾") + "：已采 " + done + " 帖 · 滚动 " + scrolls + " 轮 · 已用 " + secs + "s", "busy");
      }).catch(function(){});
    }, 1000);
    api("/api/capture", { method: "POST" }).then(function(res){
      clearInterval(tick);
      hideProgress();
      var cap = res && res.result && res.result.capture ? res.result.capture : null;
      var posts = cap ? cap.uniquePosts : null;
      var stop = cap ? cap.stopReason : null;
      setStatus("采集完成" + (posts != null ? ("：本次看到 " + posts + " 条帖子") : "") +
        (stop ? ("（停止原因：" + stop + "）") : "") + "，正在刷新归类…", "ok");
      btn.disabled = false;
      loadState(currentDate);
    }).catch(function(err){
      clearInterval(tick);
      hideProgress();
      btn.disabled = false;
      setStatus("采集失败：" + err.message, "err");
    });
  }

  function runSummary(){
    var btn = $("btn-summary");
    btn.disabled = true;
    setStatus("正在生成汇总…", "busy");
    api("/api/summary?date=" + encodeURIComponent($("date").value || ""), { method: "POST" }).then(function(res){
      btn.disabled = false;
      setStatus("");
      showSummary(res.summary);
    }).catch(function(err){
      btn.disabled = false;
      setStatus("生成汇总失败：" + err.message, "err");
    });
  }

  $("btn-capture").addEventListener("click", runCapture);
  $("btn-summary").addEventListener("click", runSummary);
  $("btn-reload").addEventListener("click", function(){ loadState($("date").value || null); });
  $("btn-unread").addEventListener("click", function(){
    var on = document.body.classList.toggle("only-unread");
    this.textContent = on ? "👁 显示全部" : "👁 只看未读";
  });
  $("modal-close").addEventListener("click", closeModal);
  $("modal").addEventListener("click", function(e){ if (e.target === $("modal")) closeModal(); });
  $("modal-body").addEventListener("click", function(e){
    var el = e.target;
    if (!el || !el.classList) return;
    if (el.classList.contains("analyze")) { analyzeComments(el); return; }
    var fb = el.getAttribute ? el.getAttribute("data-fb") : null;
    if (fb) { sendFeedback(fb); return; }
    var mark = el.getAttribute ? el.getAttribute("data-mark") : null;
    if (mark) { setMark(mark); return; }
    if (el.id === "split-btn") { splitSelected(); return; }
    if (el.id === "ask-btn") { askQuestion(); return; }
    if (el.classList.contains("research")) openResearch(currentTopic ? currentTopic.title : "");
  });
  $("seltool").addEventListener("click", function(e){
    var btn = e.target.closest ? e.target.closest("button[data-act]") : null;
    if (!btn) return;
    var act = btn.getAttribute("data-act");
    var text = window.__selText || "";
    if (act === "copy"){ if (navigator.clipboard) navigator.clipboard.writeText(text); setStatus("已复制：" + text.slice(0, 40), "ok"); hideSelTool(); return; }
    if (act === "explain"){ if (text) openExplain(text); hideSelTool(); return; }
    var url = researchUrl(act, text);
    if (url) window.open(url, "_blank", "noopener");
    hideSelTool();
  });
  $("selpanel-close").addEventListener("click", function(){ $("selpanel").classList.add("hidden"); });
  document.addEventListener("mouseup", function(e){
    if (e.target && e.target.closest && e.target.closest("#seltool,#selpanel")) return;
    var info = selectionInfo();
    var tool = $("seltool");
    if (!info){ if (tool) tool.classList.add("hidden"); return; }
    window.__selText = info.text;
    if (!tool) return;
    tool.classList.remove("hidden");
    tool.style.left = Math.max(8, Math.min(window.innerWidth - 280, info.x)) + "px";
    tool.style.top = Math.max(8, Math.min(window.innerHeight - 48, info.y + 8)) + "px";
  });
  document.addEventListener("keydown", function(e){ if (e.key === "Escape"){ closeModal(); hideSelTool(); } });

  loadState(null);
})();
</script>
</body>
</html>`;
}
