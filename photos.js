"use strict";

window.createFeatherPhotos = function createFeatherPhotos({
  getClient, selectedBird, render, notify, feedback, today, validDate
}) {
  const $ = id => document.getElementById(id);
  const uploadForm = $("photo-upload-form");
  const avatarForm = $("avatar-form");
  const previewForm = $("photo-view-form");
  const galleryPageSize = 24;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let endpoint;
  try {
    const configured = new URL(window.FEATHER_PHOTOS_URL);
    if (configured.protocol === "https:" && configured.origin + "/" === configured.href && !configured.username) {
      endpoint = configured.origin;
    }
  } catch {}
  let scope;
  let galleryShowing = false;
  let homeVisible = false;
  let paused = reduceMotion.matches;
  let timer;
  let busyScope;
  let preview;

  function element(tag, className, text) {
    const result = document.createElement(tag);
    if (className) result.className = className;
    if (text !== undefined) result.textContent = text;
    return result;
  }

  async function request(current, path, options = {}) {
    const { data, error } = await getClient().auth.getSession();
    if (current !== scope) throw new DOMException("Diary changed", "AbortError");
    if (error || !data.session) throw new Error("請重新登入後再操作。");
    const response = await fetch(endpoint + "/v1/diaries/" + current.owner + path, {
      ...options,
      headers: { ...options.headers, Authorization: "Bearer " + data.session.access_token },
      signal: current.controller.signal,
      cache: "no-store"
    });
    if (!response.ok) {
      const result = await response.json().catch(() => null);
      throw new Error(result?.message ?? "照片服務暫時無法使用。");
    }
    return response;
  }

  function avatarPath(bird) {
    return "/avatar?bird=" + encodeURIComponent(bird);
  }

  function imageUrl(current, path, version = "") {
    const cacheKey = path + "|" + version;
    if (current.images.has(cacheKey)) return current.images.get(cacheKey);
    const entry = { url: "", promise: null };
    entry.promise = request(current, path).then(response => response.blob()).then(blob => {
      if (current !== scope || current.images.get(cacheKey) !== entry) throw new DOMException("Image removed", "AbortError");
      entry.url = URL.createObjectURL(blob);
      return entry.url;
    }).catch(error => {
      if (current.images.get(cacheKey) === entry) current.images.delete(cacheKey);
      throw error;
    });
    current.images.set(cacheKey, entry);
    return entry;
  }

  function showImage(container, current, path, { className = "", version = "", placeholder = "", lazy = false } = {}) {
    const marker = element("span", "photo-wait sub", placeholder);
    container.replaceChildren(marker);
    async function load() {
      if (current !== scope || !marker.isConnected) return;
      try {
        const url = await imageUrl(current, path, version).promise;
        if (current !== scope || container.firstChild !== marker) return;
        const image = element("img", className);
        image.alt = className === "photo-large" ? "照片點滴的大圖" : "";
        image.src = url;
        container.replaceChildren(image);
      } catch {
        if (current === scope && container.firstChild === marker) marker.textContent = "圖片暫時無法載入";
      }
    }
    if (lazy && "IntersectionObserver" in window) {
      const observer = new IntersectionObserver(entries => {
        if (entries.some(entry => entry.isIntersecting)) {
          observer.disconnect();
          current.observers.delete(observer);
          load();
        }
      }, { rootMargin: "160px" });
      current.observers.set(observer, container);
      observer.observe(container);
    } else {
      queueMicrotask(load);
    }
  }

  function renderAvatar(container, bird) {
    const version = scope?.avatars.get(bird);
    if (version) showImage(container, scope, avatarPath(bird), { version });
    else container.replaceChildren(element("span", "", "📷"));
    if (container.tagName === "BUTTON") container.disabled = !scope || !endpoint;
  }

  function clearMediaCache(current) {
    for (const entry of current.images.values()) if (entry.url) URL.revokeObjectURL(entry.url);
    current.images.clear();
    for (const observer of current.observers.keys()) observer.disconnect();
    current.observers.clear();
  }

  function updateTimer() {
    clearInterval(timer);
    if (!paused && homeVisible && !galleryShowing && !document.hidden
      && !$("photo-view-dialog").open && scope?.sample.length > 1) {
      timer = setInterval(nextPhoto, 6500);
    }
    $("carousel-pause").textContent = paused ? "播放" : "暫停";
  }

  function nextPhoto() {
    if (scope?.sample.length > 1) {
      scope.slide = (scope.slide + 1) % scope.sample.length;
      renderCarousel();
    }
  }

  function renderCarousel() {
    const photo = scope?.sample[scope.slide];
    $("photo-carousel").hidden = !photo;
    if (photo) {
      $("carousel-caption").textContent = photo.caption || photo.photo_date;
      $("carousel-pause").hidden = $("carousel-next").hidden = scope.sample.length < 2;
      showImage($("carousel-photo"), scope, "/photos/" + photo.id + "/thumb");
    } else {
      $("carousel-photo").replaceChildren();
      $("carousel-caption").textContent = "";
    }
    updateTimer();
  }

  function showHomeSection(showGallery) {
    galleryShowing = showGallery;
    $("home-birds-tab").setAttribute("aria-pressed", String(!showGallery));
    $("home-photos-tab").setAttribute("aria-pressed", String(showGallery));
    $("home-birds").hidden = showGallery;
    $("home-photos").hidden = !showGallery;
    $("add-photo").disabled = !endpoint || !scope;
    if (showGallery && !endpoint) $("photo-status").textContent = "照片服務尚未設定。";
    if (showGallery && scope && endpoint && !scope.galleryLoaded) loadGallery(scope);
    updateTimer();
  }

  function setHomeVisible(visible) {
    homeVisible = visible;
    updateTimer();
  }

  async function refreshMedia(current) {
    if (!endpoint || current.refreshing) return;
    current.refreshing = true;
    const version = current.changeVersion;
    const avatarList = request(current, "/avatars").then(response => response.json());
    const sample = getClient().rpc("feather_photo_sample", { target_diary: current.owner })
      .abortSignal(current.controller.signal);
    const [avatars, sampled] = await Promise.allSettled([avatarList, sample]);
    if (current !== scope) return;
    current.refreshing = false;
    if (avatars.status === "fulfilled" && version === current.changeVersion) {
      current.avatars = new Map(avatars.value.map(item => [item.bird, item.version]));
      render();
    }
    if (sampled.status === "fulfilled" && !sampled.value.error && version === current.changeVersion) {
      current.sample = sampled.value.data;
      current.slide = 0;
      renderCarousel();
    }
  }

  function setDiary(owner) {
    if (scope?.owner === owner) {
      refreshMedia(scope);
      if (galleryShowing && endpoint) loadGallery(scope, true);
      return;
    }
    if (scope) {
      scope.controller.abort();
      clearMediaCache(scope);
    }
    scope = owner ? {
      owner, controller: new AbortController(), avatars: new Map(), images: new Map(), observers: new Map(),
      sample: [], slide: 0, galleryLoaded: false, galleryLoading: false, offset: 0, changeVersion: 0
    } : null;
    preview = null;
    busyScope = null;
    for (const form of [uploadForm, avatarForm, previewForm]) {
      form.inert = false;
      form.reset();
      feedback(form);
      form.closest("dialog").close();
    }
    $("photo-gallery").replaceChildren();
    $("photo-large").replaceChildren();
    $("photo-view-date").textContent = $("photo-view-caption").textContent = "";
    $("photo-status").textContent = "";
    $("photo-more").hidden = true;
    showHomeSection(false);
    renderCarousel();
    if (scope) refreshMedia(scope);
  }

  function galleryItem(current, photo) {
    const figure = element("figure");
    const button = element("button", "gallery-image");
    button.type = "button";
    button.setAttribute("aria-label", "查看 " + photo.photo_date + " 的照片");
    button.addEventListener("click", () => openPreview(photo));
    const caption = element("figcaption", "sub");
    caption.append(element("span", "", photo.photo_date));
    if (photo.caption) caption.append(element("p", "note", photo.caption));
    figure.append(button, caption);
    showImage(button, current, "/photos/" + photo.id + "/thumb", { lazy: true });
    return figure;
  }

  async function loadGallery(current, reset = false) {
    if (current.galleryLoading) {
      current.galleryReset ||= reset;
      return;
    }
    current.galleryLoading = true;
    const start = reset ? 0 : current.offset;
    $("photo-more").disabled = true;
    $("photo-status").textContent = "正在讀取照片…";
    try {
      const { data, error } = await getClient().from("feather_diary_photos")
        .select("id,photo_date,caption").eq("diary_owner", current.owner)
        .order("photo_date", { ascending: false }).order("created_at", { ascending: false })
        .order("id", { ascending: false }).range(start, start + galleryPageSize - 1)
        .abortSignal(current.controller.signal);
      if (current !== scope) return;
      if (error) throw error;
      current.galleryLoaded = true;
      const gallery = $("photo-gallery");
      if (reset) {
        gallery.replaceChildren();
        for (const [observer, container] of current.observers) {
          if (!container.isConnected) {
            observer.disconnect();
            current.observers.delete(observer);
          }
        }
      }
      gallery.append(...data.map(photo => galleryItem(current, photo)));
      current.offset = start + data.length;
      $("photo-more").hidden = data.length < galleryPageSize;
      $("photo-status").textContent = current.offset ? "" : "目前沒有照片點滴。";
    } catch {
      if (current === scope) {
        $("photo-status").textContent = "目前讀不到照片點滴，請重試。";
        $("photo-more").hidden = false;
      }
    } finally {
      if (current === scope) {
        current.galleryLoading = false;
        $("photo-more").disabled = false;
        if (current.galleryReset) {
          current.galleryReset = false;
          loadGallery(current, true);
        }
      }
    }
  }

  function openPreview(photo) {
    if (!scope) return;
    preview = photo;
    previewForm.inert = false;
    $("photo-view-date").textContent = photo.photo_date;
    $("photo-view-caption").textContent = photo.caption;
    $("photo-view-caption").hidden = !photo.caption;
    feedback(previewForm);
    showImage($("photo-large"), scope, "/photos/" + photo.id + "/full", { className: "photo-large", placeholder: "正在載入大圖…" });
    $("photo-view-dialog").showModal();
    updateTimer();
  }

  async function withPhotoForm(form, message, action) {
    const current = scope;
    if (!current || busyScope) return;
    busyScope = current;
    const button = form.querySelector("button[type=submit]") ?? $("delete-photo");
    const previous = button.textContent;
    button.textContent = "處理中…";
    form.inert = true;
    feedback(form);
    try {
      await action(current);
      if (current !== scope) return;
      form.closest("dialog").close();
      form.reset();
      notify(message);
    } catch (error) {
      if (current === scope) feedback(form, error.message || "照片操作未完成，請稍後再試。");
    } finally {
      button.textContent = previous;
      if (current === scope) {
        busyScope = null;
        form.inert = false;
      }
    }
  }

  async function encodeImage(image, longEdge, limit) {
    const canvas = document.createElement("canvas");
    const drawing = canvas.getContext("2d", { alpha: false });
    if (!drawing) throw new Error("這個瀏覽器無法壓縮照片。");
    try {
      for (const scale of [1, .79, .62, .48, .36]) {
        const factor = Math.min(1, longEdge * scale / Math.max(image.naturalWidth, image.naturalHeight));
        canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
        drawing.fillStyle = "#fff";
        drawing.fillRect(0, 0, canvas.width, canvas.height);
        drawing.drawImage(image, 0, 0, canvas.width, canvas.height);
        for (const quality of [.86, .73, .60]) {
          const blob = await new Promise(resolve => canvas.toBlob(resolve, "image/jpeg", quality));
          if (blob?.type === "image/jpeg" && blob.size <= limit) return blob;
        }
      }
      throw new Error("這張照片壓縮後仍太大。請裁切或另選一張照片。");
    } finally {
      canvas.width = canvas.height = 1;
    }
  }

  async function compress(file, avatar) {
    if (!file) throw new Error("請選擇一張照片。");
    if (file.type === "image/svg+xml") throw new Error("請選擇相簿照片，例如 JPEG、PNG 或 WebP。");
    const url = URL.createObjectURL(file);
    const image = new Image();
    try {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = () => reject(new Error("瀏覽器無法讀取這張照片，請試用 JPEG 或 PNG。"));
        image.src = url;
      });
      const thumb = await encodeImage(image, avatar ? 384 : 440, 100 * 1024);
      return avatar ? thumb : { thumb, full: await encodeImage(image, 1920, 600 * 1024) };
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  $("home-birds-tab").addEventListener("click", () => showHomeSection(false));
  $("home-photos-tab").addEventListener("click", () => showHomeSection(true));
  $("carousel-photo").addEventListener("click", () => {
    const photo = scope?.sample[scope.slide];
    if (photo) openPreview(photo);
  });
  $("carousel-next").addEventListener("click", nextPhoto);
  $("carousel-pause").addEventListener("click", () => {
    paused = !paused;
    updateTimer();
  });
  document.addEventListener("visibilitychange", updateTimer);
  $("photo-more").addEventListener("click", () => { if (scope) loadGallery(scope); });
  $("add-photo").addEventListener("click", () => {
    uploadForm.reset();
    uploadForm.elements.photoDate.value = today();
    feedback(uploadForm);
    $("photo-upload-dialog").showModal();
  });
  uploadForm.addEventListener("submit", event => {
    event.preventDefault();
    const file = uploadForm.elements.picture.files[0];
    const date = uploadForm.elements.photoDate.value;
    const caption = uploadForm.elements.caption.value.trim();
    withPhotoForm(uploadForm, "已新增照片點滴", async current => {
      if (!validDate(date)) throw new Error("請輸入有效的日期。");
      const { full, thumb } = await compress(file, false);
      const body = new FormData();
      body.append("full", full, "full.jpg");
      body.append("thumb", thumb, "thumb.jpg");
      body.append("date", date);
      body.append("caption", caption);
      const photo = await (await request(current, "/photos", { method: "POST", body })).json();
      if (current !== scope) return;
      current.changeVersion++;
      current.sample = [photo, ...current.sample].slice(0, 12);
      current.slide = 0;
      renderCarousel();
      loadGallery(current, true);
    });
  });
  $("edit-avatar").addEventListener("click", () => {
    const bird = selectedBird();
    if (!scope || !bird || !endpoint) return;
    avatarForm.reset();
    feedback(avatarForm);
    $("avatar-title").textContent = "更換「" + bird.name + "」的頭貼";
    $("remove-avatar").hidden = !scope.avatars.has(bird.id);
    $("avatar-dialog").showModal();
  });
  avatarForm.addEventListener("submit", event => {
    event.preventDefault();
    const bird = selectedBird();
    const file = avatarForm.elements.picture.files[0];
    if (!bird) return;
    withPhotoForm(avatarForm, "已更新頭貼", async current => {
      const body = await compress(file, true);
      const result = await (await request(current, avatarPath(bird.id), { method: "PUT", body })).json();
      if (current === scope) {
        current.changeVersion++;
        current.avatars.set(bird.id, result.version);
        render();
      }
    });
  });
  $("remove-avatar").addEventListener("click", () => {
    const bird = selectedBird();
    if (!bird || !confirm("移除這隻小寶的照片頭貼？")) return;
    withPhotoForm(avatarForm, "已移除頭貼", async current => {
      await request(current, avatarPath(bird.id), { method: "DELETE" });
      if (current === scope) {
        current.changeVersion++;
        current.avatars.delete(bird.id);
        render();
      }
    });
  });
  $("delete-photo").addEventListener("click", () => {
    const photo = preview;
    if (!photo || !confirm("刪除這筆照片點滴及圖片？")) return;
    withPhotoForm(previewForm, "已刪除照片點滴", async current => {
      await request(current, "/photos/" + photo.id, { method: "DELETE" });
      if (current === scope) {
        current.changeVersion++;
        current.sample = current.sample.filter(item => item.id !== photo.id);
        current.slide = 0;
        renderCarousel();
        if (galleryShowing) loadGallery(current, true);
      }
    });
  });
  $("photo-view-dialog").addEventListener("close", () => {
    if (!$("photo-view-dialog").open) {
      if (scope && preview) {
        const key = "/photos/" + preview.id + "/full|";
        const entry = scope.images.get(key);
        if (entry?.url) URL.revokeObjectURL(entry.url);
        scope.images.delete(key);
      }
      preview = null;
      $("photo-large").replaceChildren();
      updateTimer();
    }
  });

  return { setDiary, setHomeVisible, renderAvatar, busy: () => Boolean(busyScope) };
};
