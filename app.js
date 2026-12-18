const cfg = window.GS_STUDIO_CONFIG || window.SOULCERON_CONFIG || {};
const STORAGE_BUCKET = cfg.STORAGE_BUCKET || "productos-gs-studio";
const SUPABASE_URL = cfg.SUPABASE_URL || "";
const SUPABASE_ANON_KEY = cfg.SUPABASE_ANON_KEY || "";

let sb = null;
try {
  if (window.supabase && typeof window.supabase.createClient === "function" && SUPABASE_URL && SUPABASE_ANON_KEY) {
    sb = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
  } else {
    console.error("Configuración de Supabase incompleta o SDK no cargado.", {
      hasSupabaseSdk: Boolean(window.supabase),
      hasUrl: Boolean(SUPABASE_URL),
      hasKey: Boolean(SUPABASE_ANON_KEY)
    });
  }
} catch (initErr) {
  console.error("Error inicializando cliente de Supabase:", initErr);
}

const PASTRY_CATEGORY_ID = 2;
const KIT_CATEGORY_ID = 3;
const PASTRY_BULK_MIN_QTY = 30;
const PASTRY_BULK_DISCOUNT_RATE = 0.35;

const STORE_INITIAL_BATCH = 12;
const STORE_BATCH_STEP = 12;
let storeVisibleLimit = STORE_INITIAL_BATCH;
let storeScrollObserver = null;

function safeGetStorage(key, fallback = "") {
  try {
    const val = window.localStorage.getItem(key);
    return val !== null ? val : fallback;
  } catch (_err) {
    return fallback;
  }
}

function safeSetStorage(key, value) {
  try {
    window.localStorage.setItem(key, value);
  } catch (_err) {
    // Ignorar si el navegador restringe localStorage
  }
}

function loadInitialCartSafe() {
  try {
    const raw = safeGetStorage("gs_studio_cart", "[]");
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (_err) {
    safeSetStorage("gs_studio_cart", "[]");
    return [];
  }
}

let allProducts = [];
let allCategories = [];
let allBrands = [];
let allSalesCache = [];
let allClientsCache = [];
let allAbonosCache = [];
let allInsumosCache = [];
let allRecetasRaw = [];
let kitContentsMap = new Map();

let newProductInsumos = [];
let newProductCostManuallyEdited = false;
let cart = loadInitialCartSafe();
let posCart = [];

let kitFormComponents = [];
let kitFormEditingId = null;

let editInvoiceDraft = null;
let editInvoiceModalToken = 0;

let storeViewMode = "categories";
let selectedStoreCategory = "all";
let selectedStoreBrand = "all";
let selectedStoreType = "all";

let adminStockFilter = "all";
let selectedFacturasPeriod = "historico";
let currentUser = null;
let toastTimer = null;
let currentModalSaleId = null;

const PRODUCT_TYPE_GROUPS = [
  { key: "soportes", label: "Soportes y Bases", terms: ["soporte", "soportes", "base", "bases", "stand", "dock", "holder", "brazo", "montura"] },
  { key: "organizadores", label: "Organizadores", terms: ["organizador", "organizadores", "bandeja", "caja", "estuche", "escritorio", "modular", "gaveta"] },
  { key: "decoracion", label: "Decoración 3D", terms: ["lampara", "lámpara", "maceta", "florero", "figura", "escultura", "litofania", "litofanía", "decorativo"] },
  { key: "repuestos", label: "Piezas Técnicas", terms: ["repuesto", "engranaje", "pieza", "adaptador", "tapa", "acople", "abrazadera", "carcasa", "tecnico", "técnico"] },
  { key: "llaveros", label: "Llaveros y Merch", terms: ["llavero", "llaveros", "tag", "placa", "logo", "emblema", "corporativo", "souvenir"] },
  { key: "prototipos", label: "Modelado & Prototipos", terms: ["prototipo", "modelado", "cad", "stl", "step", "diseño", "medida", "personalizado", "servicio"] },
];

function formatCOP(val) {
  const num = Number(val || 0);
  if (!Number.isFinite(num)) return "$0";
  return "$" + num.toLocaleString("es-CO", { minimumFractionDigits: 0, maximumFractionDigits: 0 });
}

function getCategoryName(idCat) {
  const found = allCategories.find((c) => Number(c.id_categoria) === Number(idCat));
  return found ? found.nombre : "General";
}

function isPastryProduct(itemOrCategoryId) {
  if (itemOrCategoryId && typeof itemOrCategoryId === "object") {
    return Number(itemOrCategoryId.id_categoria) === PASTRY_CATEGORY_ID;
  }
  return Number(itemOrCategoryId) === PASTRY_CATEGORY_ID;
}

function isKitProduct(itemOrCategoryId) {
  if (itemOrCategoryId && typeof itemOrCategoryId === "object") {
    return Number(itemOrCategoryId.id_categoria) === KIT_CATEGORY_ID;
  }
  return Number(itemOrCategoryId) === KIT_CATEGORY_ID;
}

function isVerEnCatalogoEnabled(product) {
  if (!product) return false;
  if (product.ver_en_catalogo === false || product.ver_en_catalogo === "false" || Number(product.ver_en_catalogo) === 0) {
    return false;
  }
  return true;
}

function calculateProductLinePricing(itemOrProduct, qty) {
  const safeQty = Math.max(1, Number(qty || 1));
  const unitPrice = Number(itemOrProduct?.precio_venta ?? itemOrProduct?.precio_unitario ?? 0);
  const subtotalBruto = unitPrice * safeQty;
  const isPastry = isPastryProduct(itemOrProduct);
  const discountApplied = isPastry && safeQty >= PASTRY_BULK_MIN_QTY;
  const discountAmount = discountApplied
    ? Math.round(subtotalBruto * PASTRY_BULK_DISCOUNT_RATE)
    : 0;
  const subtotalFinal = Math.max(0, subtotalBruto - discountAmount);
  const effectiveUnitPrice = safeQty > 0 ? subtotalFinal / safeQty : unitPrice;

  return {
    isPastry,
    qty: safeQty,
    unitPrice,
    subtotalBruto,
    discountApplied,
    discountAmount,
    subtotalFinal,
    effectiveUnitPrice
  };
}

function normalizeText(str = "") {
  return String(str)
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function escapeRegExp(str = "") {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function escapeHtml(str = "") {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function syncBodyModalScrollLock() {
  const modalIds = [
    "custom-quote-modal",
    "edit-invoice-modal",
    "kit-editor-modal",
    "new-product-modal",
    "delete-category-modal",
    "credit-abono-modal",
    "invoice-modal",
    "product-image-lightbox"
  ];
  const anyOpen = modalIds.some((id) => {
    const el = document.getElementById(id);
    return el && !el.classList.contains("hidden");
  });
  document.body.style.overflow = anyOpen ? "hidden" : "";
}

function openCustomQuoteModal() {
  const modal = document.getElementById("custom-quote-modal");
  if (!modal) return;
  modal.classList.remove("hidden");
  modal.scrollTop = 0;
  syncBodyModalScrollLock();
}

function closeCustomQuoteModal() {
  document.getElementById("custom-quote-modal")?.classList.add("hidden");
  syncBodyModalScrollLock();
}

function submitCustomQuoteToWhatsApp(event) {
  event.preventDefault();
  const serviceType = document.getElementById("quote-service-type")?.value || "Proyecto 3D a medida";
  const material = document.getElementById("quote-material")?.value || "Asesoría del estudio";
  const quantity = Math.max(1, Number(document.getElementById("quote-quantity")?.value || 1));
  const description = (document.getElementById("quote-description")?.value || "").trim();
  const clientName = (document.getElementById("quote-client-name")?.value || "").trim();
  const city = (document.getElementById("quote-city")?.value || "").trim();

  if (!description || !clientName) {
    alert("Por favor completa tu nombre y la descripción de tu proyecto o pieza.");
    return;
  }

  const msg =
    `SOLICITUD DE COTIZACIÓN 3D - GS CREATIVE STUDIO (@bygsstudio)\n\n` +
    `*Cliente:* ${clientName}\n` +
    `*Servicio:* ${serviceType}\n` +
    `*Material:* ${material}\n` +
    `*Cantidad estimada:* ${quantity}\n` +
    (city ? `*Ciudad / Entrega:* ${city}\n` : "") +
    `\n*Detalles / Medidas / Enlace:*\n${description}\n\n` +
    `Hola GS Creative Studio, me gustaría recibir cotización y tiempos de entrega.`;

  const waNumber = cfg.WHATSAPP_NUMBER || "573019326081";
  window.open(`https://wa.me/${waNumber}?text=${encodeURIComponent(msg)}`, "_blank");
  closeCustomQuoteModal();
}

function openProductImageLightbox(imageUrl, titleText = "") {
  if (!imageUrl) return;
  const modal = document.getElementById("product-image-lightbox");
  const imgEl = document.getElementById("lightbox-product-img");
  const captionEl = document.getElementById("lightbox-product-caption");
  if (!modal || !imgEl) return;

  imgEl.src = imageUrl;
  imgEl.alt = titleText || "Imagen del producto";
  if (captionEl) {
    captionEl.textContent = titleText || "Vista previa del producto";
    captionEl.classList.toggle("hidden", !titleText);
  }
  modal.classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeProductImageLightbox() {
  const modal = document.getElementById("product-image-lightbox");
  const imgEl = document.getElementById("lightbox-product-img");
  if (modal) modal.classList.add("hidden");
  if (imgEl) imgEl.src = "";
  syncBodyModalScrollLock();
}

function handleImageLightboxBackdropClick(event) {
  if (!event.target) return;
  if (
    event.target.id === "product-image-lightbox" ||
    event.target.classList.contains("sc-lightbox-main")
  ) {
    closeProductImageLightbox();
  }
}

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    const lightbox = document.getElementById("product-image-lightbox");
    if (lightbox && !lightbox.classList.contains("hidden")) {
      closeProductImageLightbox();
    }
  }
});

function isHiddenOrArchivedItem(product) {
  if (!product) return true;
  if (product.archivado === true || product.archivado === "true" || Number(product.archivado) === 1) return true;
  if (product.activo === false || product.activo === "false") return true;
  const norm = normalizeText(product.nombre || "");
  if (!norm) return false;
  if (norm.startsWith("[archivado]") || norm.includes("[archivado]")) return true;
  if (norm.includes("descontinuado")) return true;
  if (/\bviejo\b/.test(norm)) return true;
  return false;
}

function containsNormalizedTerm(haystackNorm, rawTerm) {
  const termNorm = normalizeText(rawTerm);
  if (!haystackNorm || !termNorm) return false;
  if (termNorm.length <= 4 && !termNorm.includes(" ")) {
    const regex = new RegExp(`(^|[^a-z0-9])${escapeRegExp(termNorm)}([^a-z0-9]|$)`);
    return regex.test(haystackNorm);
  }
  return haystackNorm.includes(termNorm);
}

function matchesBrandInProductName(productName, brandName) {
  if (!brandName || brandName === "all") return true;
  return containsNormalizedTerm(normalizeText(productName || ""), brandName);
}

function matchesProductType(productName, typeKey) {
  if (!typeKey || typeKey === "all") return true;
  const group = PRODUCT_TYPE_GROUPS.find((g) => g.key === typeKey);
  if (!group) return true;
  const prodNorm = normalizeText(productName || "");
  return group.terms.some((term) => containsNormalizedTerm(prodNorm, term));
}

function getColombiaParts(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (isNaN(d.getTime())) {
    return { y: 2026, m: 1, day: 1, dateStr: "1970-01-01", monthPrefix: "1970-01", weekStartStr: "1970-01-01" };
  }
  const fmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  });
  const parts = {};
  fmt.formatToParts(d).forEach((p) => {
    parts[p.type] = p.value;
  });
  const y = Number(parts.year);
  const m = Number(parts.month);
  const day = Number(parts.day);
  const dateStr = `${parts.year}-${parts.month}-${parts.day}`;
  const monthPrefix = `${parts.year}-${parts.month}`;

  const utcMid = new Date(Date.UTC(y, m - 1, day));
  const dow = utcMid.getUTCDay();
  const diffToMonday = dow === 0 ? -6 : 1 - dow;
  utcMid.setUTCDate(utcMid.getUTCDate() + diffToMonday);
  const weekStartStr = utcMid.toISOString().slice(0, 10);

  return { y, m, day, dateStr, monthPrefix, weekStartStr };
}

function showCartToast(messageText) {
  let toast = document.getElementById("soul-cart-toast");
  if (!toast) {
    toast = document.createElement("div");
    toast.id = "soul-cart-toast";
    toast.style.cssText =
      "position:fixed;bottom:82px;left:50%;transform:translateX(-50%) translateY(16px);" +
      "z-index:60;background-color:#183624;color:#ffffff;padding:12px 18px;border-radius:9999px;" +
      "box-shadow:0 10px 25px rgba(24,54,36,0.28);font-size:13px;font-weight:600;" +
      "display:flex;align-items:center;gap:8px;opacity:0;pointer-events:none;" +
      "transition:opacity 0.2s ease,transform 0.2s ease;max-width:90vw;white-space:nowrap;";
    document.body.appendChild(toast);
  }

  toast.innerHTML =
    `<span style="display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;border-radius:9999px;background-color:#244C34;color:#fff;font-size:11px;font-weight:700;">+</span>` +
    `<span style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(messageText)}</span>`;

  requestAnimationFrame(() => {
    toast.style.opacity = "1";
    toast.style.transform = "translateX(-50%) translateY(0)";
  });

  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.style.opacity = "0";
    toast.style.transform = "translateX(-50%) translateY(16px)";
  }, 2200);
}

function pulseCartBadge() {
  const badge = document.getElementById("cart-count-badge");
  if (!badge) return;
  badge.style.transition = "transform 0.18s ease";
  badge.style.transform = "scale(1.3)";
  setTimeout(() => {
    badge.style.transform = "scale(1)";
  }, 180);
}

function setupStoreProgressiveScroll() {
  const sentinel = document.getElementById("store-scroll-sentinel");
  if (sentinel && "IntersectionObserver" in window) {
    if (storeScrollObserver) storeScrollObserver.disconnect();
    storeScrollObserver = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting && storeViewMode === "products") {
            loadMoreStoreProducts();
          }
        });
      },
      { root: null, rootMargin: "240px 0px", threshold: 0.01 }
    );
    storeScrollObserver.observe(sentinel);
  }

  window.addEventListener(
    "scroll",
    () => {
      if (storeViewMode !== "products") return;
      const scrollPos = window.innerHeight + window.scrollY;
      const docHeight = document.documentElement.scrollHeight;
      if (docHeight - scrollPos < 360) {
        loadMoreStoreProducts();
      }
    },
    { passive: true }
  );
}

function resetStoreVisibleLimit() {
  storeVisibleLimit = STORE_INITIAL_BATCH;
}

function loadMoreStoreProducts() {
  if (storeViewMode !== "products") return;
  const filtered = getFilteredStoreProducts();
  if (storeVisibleLimit >= filtered.length) return;
  storeVisibleLimit = Math.min(filtered.length, storeVisibleLimit + STORE_BATCH_STEP);
  renderStoreCatalog();
}

function handleStoreFilterOrSearchChange() {
  resetStoreVisibleLimit();
  renderStoreCatalog();
}

document.addEventListener("DOMContentLoaded", async () => {
  try {
    updateCartBadge();
    setupPosAutocompleteListeners();
    setupKitComponentSearchListeners();
    setupStoreProgressiveScroll();
    renderTypeChips();
    renderBrandFilterOptions();
    renderStoreCatalog();

    await loadCatalogData();
    renderBrandFilterOptions();
    renderStoreCatalog();

    if (sb && sb.auth) {
      try {
        const { data } = await sb.auth.getSession();
        if (data && data.session) {
          currentUser = data.session.user;
          await showAdminDashboard();
        }
      } catch (authErr) {
        console.warn("No se pudo verificar la sesión de admin:", authErr);
      }
    }
  } catch (bootErr) {
    console.error("Error durante la carga inicial:", bootErr);
  }
});

async function loadCatalogData() {
  if (!sb) {
    const grid = document.getElementById("store-categories-grid");
    if (grid && allCategories.length === 0) {
      grid.innerHTML = `<div class="col-span-full bg-white rounded-3xl p-8 text-center border border-pink-100 text-sm text-gray-500">No se pudo conectar con el catálogo. Verifica la configuración de conexión o recarga la página.</div>`;
    }
    return;
  }

  try {
    const [catsRes, prodsRes, recetasRes, insumosRes, brandsRes] = await Promise.allSettled([
      sb.from("categorias").select("*").order("id_categoria", { ascending: true }),
      sb.from("productos").select("*").order("nombre", { ascending: true }),
      sb.from("recetas").select("*"),
      sb.from("insumos").select("*"),
      sb.from("marcas").select("*").eq("activa", true).order("orden", { ascending: true }).order("nombre", { ascending: true })
    ]);

    const catsData = catsRes.status === "fulfilled" ? catsRes.value : null;
    const prodsData = prodsRes.status === "fulfilled" ? prodsRes.value : null;
    const recetasData = recetasRes.status === "fulfilled" ? recetasRes.value : null;
    const insumosData = insumosRes.status === "fulfilled" ? insumosRes.value : null;
    const brandsData = brandsRes.status === "fulfilled" ? brandsRes.value : null;

    if (prodsData && prodsData.error) {
      console.error("Error cargando productos:", prodsData.error);
    }
    if (catsData && catsData.error) {
      console.error("Error cargando categorías:", catsData.error);
    }

    if (catsData && !catsData.error && Array.isArray(catsData.data)) {
      allCategories = catsData.data;
    }
    if (prodsData && !prodsData.error && Array.isArray(prodsData.data)) {
      allProducts = prodsData.data.filter((p) => !isHiddenOrArchivedItem(p));
    }

    allRecetasRaw = (recetasData && !recetasData.error && Array.isArray(recetasData.data)) ? recetasData.data : [];
    const allInsumosRaw = (insumosData && !insumosData.error && Array.isArray(insumosData.data)) ? insumosData.data : [];
    allInsumosCache = [...allInsumosRaw].sort((a, b) =>
      String(a.nombre || "").localeCompare(String(b.nombre || ""), "es", { sensitivity: "base" })
    );

    if (brandsData && !brandsData.error && Array.isArray(brandsData.data)) {
      allBrands = brandsData.data;
    }

    const prodNameById = new Map(
      allProducts.map((p) => [Number(p.id_producto), p.nombre])
    );
    const insumoById = new Map(
      allInsumosRaw.map((ins) => [Number(ins.id_insumo), ins])
    );
    window.__allInsumosById = insumoById;

    const nextKitMap = new Map();
    allRecetasRaw.forEach((r) => {
      const kitId = Number(r.id_producto);
      if (!nextKitMap.has(kitId)) nextKitMap.set(kitId, []);

      const prodCompId = r.id_producto_componente != null ? Number(r.id_producto_componente) : null;
      const insumoId = r.id_insumo != null ? Number(r.id_insumo) : null;
      const insumoObj = insumoId ? insumoById.get(insumoId) : null;

      let resolvedName = null;
      if (prodCompId && prodNameById.has(prodCompId)) {
        resolvedName = prodNameById.get(prodCompId);
      } else if (insumoObj) {
        if (insumoObj.id_producto && prodNameById.has(Number(insumoObj.id_producto))) {
          resolvedName = prodNameById.get(Number(insumoObj.id_producto));
        } else if (insumoObj.nombre) {
          resolvedName = insumoObj.nombre;
        }
      } else if (insumoId && prodNameById.has(insumoId)) {
        resolvedName = prodNameById.get(insumoId);
      }

      const itemName = resolvedName || "Ítem incluido";

      nextKitMap.get(kitId).push({
        id_producto_componente: prodCompId,
        id_insumo: insumoId,
        nombre: itemName,
        cantidad: Number(r.cantidad_usada || 1),
        unidad: insumoObj?.unidad_medida || ""
      });
    });

    kitContentsMap = nextKitMap;
  } catch (err) {
    console.error("Excepción en loadCatalogData:", err);
  }
}

function renderKitContentsBlock(product) {
  if (!isKitProduct(product)) {
    return "";
  }

  const idProd = Number(product.id_producto);
  const items = kitContentsMap.get(idProd) || [];

  if (!items.length) {
    return `
      <div class="kit-contents-box">
        <div class="kit-contents-title">Contenido del set</div>
        <div class="text-[11px] text-gray-400 italic">Consultar detalle por WhatsApp</div>
      </div>`;
  }

  const rowsHtml = items
    .map((item) => {
      const qtyText =
        item.cantidad > 1 || (item.unidad && item.unidad.toLowerCase() !== "unidad" && item.unidad.toLowerCase() !== "unidades")
          ? `${item.cantidad}${item.unidad ? ` ${item.unidad}` : " uds"}`
          : "1 ud";
      return `<li><span>• ${escapeHtml(item.nombre)}</span><span class="kit-contents-qty">${qtyText}</span></li>`;
    })
    .join("");

  return `
    <div class="kit-contents-box">
      <div class="kit-contents-title">Incluye:</div>
      <ul class="kit-contents-list">${rowsHtml}</ul>
    </div>`;
}

function goToCatalogCategoriesHome() {
  switchMainView("store", { resetToCategories: true });
}

function switchMainView(view, options = {}) {
  const storeEl = document.getElementById("view-store");
  const adminEl = document.getElementById("view-admin");
  const btnStore = document.getElementById("nav-store-btn");
  const btnAdmin = document.getElementById("nav-admin-btn");
  if (!storeEl || !adminEl) return;

  if (view === "store") {
    storeEl.classList.remove("hidden");
    adminEl.classList.add("hidden");
    if (btnStore) btnStore.className = "px-2.5 sm:px-3 py-1.5 rounded-full text-xs sm:text-sm font-semibold bg-soul-pastel text-soul-strawberry transition";
    if (btnAdmin) btnAdmin.className = "px-2.5 sm:px-3 py-1.5 rounded-full text-xs sm:text-sm font-medium text-gray-600 hover:bg-pink-50 hover:text-soul-strawberry transition flex items-center gap-1";

    if (options.resetToCategories) {
      returnToCategoriesView();
      try {
        window.scrollTo({ top: 0, behavior: "smooth" });
      } catch (_e) {
        window.scrollTo(0, 0);
      }
    }

    updateCartBadge();
    loadCatalogData().then(() => {
      renderBrandFilterOptions();
      if (options.resetToCategories) {
        returnToCategoriesView();
      } else {
        renderStoreCatalog();
      }
      updateCartBadge();
    });
  } else {
    storeEl.classList.add("hidden");
    adminEl.classList.remove("hidden");
    if (btnAdmin) btnAdmin.className = "px-2.5 sm:px-3 py-1.5 rounded-full text-xs sm:text-sm font-semibold bg-soul-pastel text-soul-strawberry transition flex items-center gap-1";
    if (btnStore) btnStore.className = "px-2.5 sm:px-3 py-1.5 rounded-full text-xs sm:text-sm font-medium text-gray-600 hover:bg-pink-50 hover:text-soul-strawberry transition";
    updateCartBadge();
    if (currentUser) showAdminDashboard();
  }
}

function isStoreDisplayableProduct(product) {
  if (!product || isHiddenOrArchivedItem(product)) return false;
  return isVerEnCatalogoEnabled(product);
}

function getAvailableStoreProducts() {
  return allProducts.filter(isStoreDisplayableProduct);
}

function getCategoryRepresentativeImage(catId) {
  const catObj = allCategories.find((c) => String(c.id_categoria) === String(catId));
  if (catObj && catObj.imagen_url) {
    return catObj.imagen_url;
  }

  const displayableInCat = getAvailableStoreProducts().filter(
    (p) => String(p.id_categoria) === String(catId) && p.imagen_url
  );
  if (displayableInCat.length > 0) return displayableInCat[0].imagen_url;

  const anyInCatWithImg = allProducts.find(
    (p) => !isHiddenOrArchivedItem(p) && String(p.id_categoria) === String(catId) && p.imagen_url
  );
  return anyInCatWithImg ? anyInCatWithImg.imagen_url : "";
}

function getCategoryEmoji(catName = "") {
  const norm = normalizeText(catName);
  if (norm.includes("set") || norm.includes("ensamble") || norm.includes("kit")) return "🧩";
  if (norm.includes("lote") || norm.includes("b2b") || norm.includes("serie") || norm.includes("volumen")) return "🏭";
  if (norm.includes("modelado") || norm.includes("cad") || norm.includes("prototipo")) return "📐";
  if (norm.includes("impresion") || norm.includes("3d") || norm.includes("pieza")) return "🧊";
  return "⚙️";
}

function syncPastryBannerVisibility() {
  const banner = document.getElementById("sweetceron-promo-banner");
  if (!banner) return;
  const show = selectedStoreCategory === String(PASTRY_CATEGORY_ID);
  banner.classList.toggle("hidden", !show);
}

function openCategoryCatalog(catId) {
  selectedStoreCategory = String(catId);
  storeViewMode = "products";
  resetStoreVisibleLimit();
  syncStoreViewVisibility();
  syncPastryBannerVisibility();
  renderStoreCategoryPills();
  renderStoreCatalog();
  document.getElementById("store-products-view")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function openAllCategoriesCatalog() {
  selectedStoreCategory = "all";
  storeViewMode = "products";
  resetStoreVisibleLimit();
  syncStoreViewVisibility();
  syncPastryBannerVisibility();
  renderStoreCategoryPills();
  renderStoreCatalog();
  document.getElementById("store-products-view")?.scrollIntoView({ behavior: "smooth", block: "start" });
}

function returnToCategoriesView() {
  storeViewMode = "categories";
  selectedStoreCategory = "all";
  selectedStoreBrand = "all";
  selectedStoreType = "all";
  resetStoreVisibleLimit();
  const brandSel = document.getElementById("store-brand-filter");
  const searchInp = document.getElementById("store-search");
  if (brandSel) brandSel.value = "all";
  if (searchInp) searchInp.value = "";
  syncStoreViewVisibility();
  syncPastryBannerVisibility();
  renderTypeChips();
  renderStoreCategoriesGrid();
}

function syncStoreViewVisibility() {
  const catView = document.getElementById("store-categories-view");
  const prodView = document.getElementById("store-products-view");
  if (!catView || !prodView) return;

  if (storeViewMode === "categories") {
    catView.classList.remove("hidden");
    prodView.classList.add("hidden");
  } else {
    catView.classList.add("hidden");
    prodView.classList.remove("hidden");
  }
}

function renderStoreCategoriesGrid() {
  const grid = document.getElementById("store-categories-grid");
  if (!grid) return;

  const displayable = getAvailableStoreProducts();
  const categoriesToShow = allCategories.length > 0
    ? allCategories
    : [
        { id_categoria: 1, nombre: "Impresión 3D & Piezas" },
        { id_categoria: 2, nombre: "Producción por Lotes / B2B" }
      ];

  grid.innerHTML = categoriesToShow
    .map((cat) => {
      const catId = String(cat.id_categoria);
      const catName = cat.nombre || "Categoría";
      const isPastryCat = Number(cat.id_categoria) === PASTRY_CATEGORY_ID;
      const count = displayable.filter((p) => String(p.id_categoria) === catId).length;
      const repImg = getCategoryRepresentativeImage(catId);
      const emoji = getCategoryEmoji(catName);

      const visualBlock = repImg
        ? `<img src="${escapeHtml(repImg)}" alt="${escapeHtml(catName)}" class="cursor-pointer transition duration-300 group-hover:scale-105" />`
        : `<div class="catalog-media-fallback bg-gradient-to-br from-soul-pastel via-pink-100 to-soul-cream flex flex-col items-center justify-center p-6 text-center">
             <span class="w-14 h-14 rounded-full bg-white text-soul-strawberry font-brand font-bold text-xl flex items-center justify-center shadow-sm mb-2">GS</span>
             <span class="text-xs font-semibold uppercase tracking-wider text-soul-strawberry">${escapeHtml(catName)}</span>
           </div>`;

      const subtitleText = isPastryCat
        ? `${count} producto(s) · 35% dto. desde 30 uds.`
        : `${count} producto(s) visibles`;

      return `
        <div onclick="openCategoryCatalog('${escapeHtml(catId)}')" role="button" tabindex="0"
          onkeydown="if(event.key==='Enter'||event.key===' '){event.preventDefault();openCategoryCatalog('${escapeHtml(catId)}');}"
          class="group bg-white rounded-3xl overflow-hidden border border-pink-100 shadow-sm hover:shadow-md transition flex flex-col cursor-pointer min-w-0">
          <div class="catalog-media-box relative">
            ${visualBlock}
            <span class="absolute top-3 left-3 px-3 py-1 rounded-full text-xs font-bold bg-white/95 text-soul-strawberry shadow-sm pointer-events-none">
              ${emoji} ${escapeHtml(catName)}
            </span>
          </div>
          <div class="p-4 sm:p-5 flex items-center justify-between gap-3 w-full flex-1 text-left min-w-0">
            <div class="min-w-0">
              <h3 class="font-brand text-lg sm:text-xl font-bold text-soul-dark group-hover:text-soul-strawberry transition truncate">
                ${escapeHtml(catName)}
              </h3>
              <p class="text-xs text-gray-500 mt-0.5">${escapeHtml(subtitleText)}</p>
            </div>
            <span class="px-3 py-2 rounded-full bg-soul-pastel text-soul-strawberry text-xs font-bold group-hover:bg-soul-pink group-hover:text-white transition shrink-0">
              Explorar →
            </span>
          </div>
        </div>`;
    })
    .join("");
}

function renderStoreCategoryPills() {
  const pillsWrap = document.getElementById("store-category-filters");
  if (!pillsWrap) return;

  const categoriesToShow = allCategories.length > 0
    ? allCategories
    : [
        { id_categoria: 1, nombre: "Impresión 3D & Piezas" },
        { id_categoria: 2, nombre: "Producción por Lotes / B2B" }
      ];

  const allActive = selectedStoreCategory === "all";
  let html = `
    <button type="button" onclick="setStoreCategory('all')"
      class="px-3.5 py-1.5 rounded-full text-xs font-semibold transition ${
        allActive
          ? "bg-soul-pink text-white shadow-sm"
          : "bg-white text-gray-700 border border-pink-100 hover:bg-soul-pastel"
      }">
      Todos
    </button>`;

  html += categoriesToShow
    .map((cat) => {
      const catId = String(cat.id_categoria);
      const active = selectedStoreCategory === catId;
      const emoji = getCategoryEmoji(cat.nombre);
      return `
        <button type="button" onclick="setStoreCategory('${escapeHtml(catId)}')"
          class="px-3.5 py-1.5 rounded-full text-xs font-semibold transition ${
            active
              ? "bg-soul-pink text-white shadow-sm"
              : "bg-white text-gray-700 border border-pink-100 hover:bg-soul-pastel"
          }">
          ${emoji} ${escapeHtml(cat.nombre)}
        </button>`;
    })
    .join("");

  pillsWrap.innerHTML = html;
}

function setStoreCategory(catId) {
  selectedStoreCategory = String(catId);
  storeViewMode = "products";
  resetStoreVisibleLimit();
  syncStoreViewVisibility();
  syncPastryBannerVisibility();
  renderStoreCategoryPills();
  renderStoreCatalog();
}

function renderBrandFilterOptions() {
  const selectEl = document.getElementById("store-brand-filter");
  if (!selectEl) return;

  const available = getAvailableStoreProducts();
  const prevValue = selectedStoreBrand;

  const optionsHtml = [
    `<option value="all">Todas las líneas / materiales (${available.length})</option>`,
    ...allBrands.map((b) => {
      const bName = b.nombre || "";
      const count = available.filter((p) => matchesBrandInProductName(p.nombre, bName)).length;
      return `<option value="${escapeHtml(bName)}">${escapeHtml(bName)} (${count})</option>`;
    })
  ].join("");

  selectEl.innerHTML = optionsHtml;

  const exists = prevValue === "all" || allBrands.some((b) => b.nombre === prevValue);
  selectedStoreBrand = exists ? prevValue : "all";
  selectEl.value = selectedStoreBrand;
}

function setStoreBrand(brandName) {
  selectedStoreBrand = brandName || "all";
  resetStoreVisibleLimit();
  renderStoreCatalog();
}

function renderTypeChips() {
  const chipsEl = document.getElementById("store-type-chips");
  if (!chipsEl) return;

  const allChipClass =
    selectedStoreType === "all"
      ? "bg-soul-strawberry text-white"
      : "bg-soul-cream text-gray-700 border border-pink-200 hover:bg-soul-pastel";

  let html = `
    <button type="button" onclick="setStoreProductType('all')"
      class="px-3 py-1 rounded-full text-[11px] font-semibold transition ${allChipClass}">
      Todo tipo
    </button>`;

  html += PRODUCT_TYPE_GROUPS.map((g) => {
    const active = selectedStoreType === g.key;
    const cls = active
      ? "bg-soul-strawberry text-white"
      : "bg-soul-cream text-gray-700 border border-pink-200 hover:bg-soul-pastel";
    return `
      <button type="button" onclick="setStoreProductType('${g.key}')"
        class="px-3 py-1 rounded-full text-[11px] font-semibold transition ${cls}">
        ${escapeHtml(g.label)}
      </button>`;
  }).join("");

  chipsEl.innerHTML = html;
}

function setStoreProductType(typeKey) {
  selectedStoreType = typeKey || "all";
  resetStoreVisibleLimit();
  renderTypeChips();
  renderStoreCatalog();
}

function readPastryCardQty(idProducto) {
  const input = document.getElementById(`pastry-qty-${idProducto}`);
  const val = Number(input?.value || 1);
  return Number.isFinite(val) && val >= 1 ? Math.floor(val) : 1;
}

function stepPastryCardQty(idProducto, delta) {
  const input = document.getElementById(`pastry-qty-${idProducto}`);
  if (!input) return;
  const current = readPastryCardQty(idProducto);
  const next = Math.max(1, current + delta);
  input.value = String(next);
  updatePastryCardCalculation(idProducto);
}

function updatePastryCardCalculation(idProducto) {
  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  if (!prod || !isPastryProduct(prod)) return;

  const qty = readPastryCardQty(idProducto);
  const calc = calculateProductLinePricing(prod, qty);

  const totalEl = document.getElementById(`pastry-total-${idProducto}`);
  const detailEl = document.getElementById(`pastry-calc-detail-${idProducto}`);

  if (totalEl) {
    totalEl.textContent = formatCOP(calc.subtotalFinal);
  }

  if (detailEl) {
    if (calc.discountApplied) {
      detailEl.innerHTML =
        `<span class="pastry-discount-pill">35% dto. aplicado (30+ uds.)</span> ` +
        `<span class="line-through text-gray-400 ml-1">${formatCOP(calc.subtotalBruto)}</span> ` +
        `<span class="text-emerald-700 font-bold">Ahorras ${formatCOP(calc.discountAmount)}</span>`;
    } else {
      const missing = PASTRY_BULK_MIN_QTY - qty;
      detailEl.innerHTML =
        `Subtotal: <strong>${formatCOP(calc.subtotalBruto)}</strong> · ` +
        `<span class="text-soul-strawberry font-medium">35% dto. desde ${PASTRY_BULK_MIN_QTY} uds. (te faltan ${missing})</span>`;
    }
  }
}

function addPastryProductToCartFromCard(idProducto, btnElement) {
  const qty = readPastryCardQty(idProducto);
  addToCart(idProducto, btnElement, qty);
}

function getFilteredStoreProducts() {
  const search = normalizeText(document.getElementById("store-search")?.value || "");

  return getAvailableStoreProducts().filter((p) => {
    const matchCat = selectedStoreCategory === "all" || String(p.id_categoria) === String(selectedStoreCategory);
    if (!matchCat) return false;

    if (!matchesBrandInProductName(p.nombre, selectedStoreBrand)) return false;
    if (!matchesProductType(p.nombre, selectedStoreType)) return false;

    if (!search) return true;

    const matchName = normalizeText(p.nombre || "").includes(search);
    const isKit = isKitProduct(p);
    const kitItems = isKit ? (kitContentsMap.get(Number(p.id_producto)) || []) : [];
    const matchKitContents = kitItems.some((item) => normalizeText(item.nombre).includes(search));
    return matchName || matchKitContents;
  });
}

function renderStoreCatalog() {
  renderStoreCategoriesGrid();
  syncStoreViewVisibility();
  syncPastryBannerVisibility();
  renderStoreCategoryPills();

  const badgeEl = document.getElementById("store-active-category-badge");
  const countEl = document.getElementById("store-results-count");
  const grid = document.getElementById("store-products-grid");
  const loadMoreBtn = document.getElementById("store-load-more-btn");
  const scrollStatusEl = document.getElementById("store-scroll-status");
  if (!grid) return;

  if (badgeEl) {
    badgeEl.textContent =
      selectedStoreCategory === "all"
        ? "Todos los productos"
        : getCategoryName(selectedStoreCategory);
  }

  const filtered = getFilteredStoreProducts();
  const visible = filtered.slice(0, storeVisibleLimit);

  if (countEl) {
    countEl.textContent =
      visible.length < filtered.length
        ? `Mostrando ${visible.length} de ${filtered.length} producto(s)`
        : `${filtered.length} producto(s)`;
  }

  if (loadMoreBtn && scrollStatusEl) {
    if (filtered.length === 0) {
      loadMoreBtn.classList.add("hidden");
      scrollStatusEl.textContent = "";
    } else if (visible.length < filtered.length) {
      loadMoreBtn.classList.remove("hidden");
      scrollStatusEl.textContent = `Desliza hacia abajo para cargar más (${visible.length}/${filtered.length})`;
    } else {
      loadMoreBtn.classList.add("hidden");
      scrollStatusEl.textContent = filtered.length > STORE_INITIAL_BATCH ? `Todos los ${filtered.length} productos cargados` : "";
    }
  }

  if (filtered.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full bg-white rounded-3xl p-10 text-center border border-pink-100 space-y-3">
        <p class="text-lg font-brand text-soul-strawberry font-bold">No encontramos productos en el catálogo con esos filtros</p>
        <p class="text-xs text-gray-500">Prueba limpiando la línea/material, el tipo de producto o el texto de búsqueda.</p>
        <button type="button" onclick="returnToCategoriesView()"
          class="px-4 py-2 rounded-full bg-soul-pink text-white text-xs font-semibold hover:bg-soul-strawberry transition">
          Volver a Categorías
        </button>
      </div>`;
    return;
  }

  grid.innerHTML = visible.map((p) => {
    const catName = getCategoryName(p.id_categoria);
    const isPastry = isPastryProduct(p);
    const stockNum = Number(p.stock_actual || 0);
    const isOutOfStock = stockNum <= 0;
    const safeImgJs = p.imagen_url ? String(p.imagen_url).replace(/\\/g, "\\\\").replace(/'/g, "\\'") : "";
    const safeTitleJs = escapeHtml(p.nombre || "").replace(/'/g, "\\'");

    const imageBlock = p.imagen_url
      ? `<img src="${escapeHtml(p.imagen_url)}" alt="${escapeHtml(p.nombre)}" onclick="openProductImageLightbox('${safeImgJs}', '${safeTitleJs}')" title="Clic para ampliar imagen" class="catalog-media-clickable transition duration-300" />`
      : `<div class="catalog-media-fallback bg-gradient-to-br from-soul-pastel via-pink-100 to-soul-cream flex flex-col items-center justify-center p-4 text-center">
           <span class="w-12 h-12 rounded-full bg-white/90 text-soul-pink font-brand font-bold text-lg flex items-center justify-center shadow-sm mb-2">GS</span>
           <span class="text-[11px] font-semibold uppercase tracking-wider text-soul-strawberry">${escapeHtml(catName)}</span>
         </div>`;

    const kitContentsHtml = renderKitContentsBlock(p);

    if (isPastry) {
      const initialCalc = calculateProductLinePricing(p, 1);
      const stockLabel = stockNum > 0 ? `Disponibles: ${stockNum} uds.` : "bajo pedido / fabricación 3D";

      return `
        <div class="group bg-white rounded-2xl sm:rounded-3xl overflow-hidden border border-pink-200 shadow-sm hover:shadow-md transition flex flex-col min-w-0">
          <div class="catalog-media-box relative">
            ${imageBlock}
            <span class="absolute top-2 left-2 sm:top-3 sm:left-3 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full text-[10px] sm:text-[11px] font-semibold bg-white/95 text-soul-strawberry shadow-sm pointer-events-none">
              🏭 Lotes / B2B
            </span>
            <span class="hidden sm:inline-block absolute top-3 right-3 px-2.5 py-1 rounded-full text-[10px] font-bold bg-emerald-600 text-white shadow-sm pointer-events-none">
              35% OFF · 30+ uds.
            </span>
          </div>
          <div class="p-3 sm:p-4 flex-1 flex flex-col justify-between space-y-2.5 sm:space-y-3 min-w-0">
            <div>
              <h3 class="font-semibold text-xs sm:text-base text-soul-dark line-clamp-2">${escapeHtml(p.nombre)}</h3>
              <div class="mt-1">
                ${isOutOfStock
                  ? `<span class="out-of-stock-tag">bajo pedido / fabricación 3D</span>`
                  : `<p class="text-[10px] sm:text-[11px] text-gray-500">${escapeHtml(stockLabel)}</p>`}
              </div>
              <p class="text-xs text-gray-600 mt-1">
                Precio ud.: <strong class="text-soul-dark">${formatCOP(p.precio_venta)}</strong>
              </p>
              <p class="hidden sm:block text-[11px] font-semibold text-soul-strawberry mt-0.5">
                35% de descuento desde 30 unidades de este producto (no aplica a toda la factura).
              </p>
            </div>

            <div class="pastry-calc-box space-y-2">
              <div class="flex flex-wrap items-center justify-between gap-1.5">
                <label for="pastry-qty-${p.id_producto}" class="text-[11px] font-bold text-gray-700">Cant.:</label>
                <div class="flex items-center gap-1">
                  <button type="button" onclick="stepPastryCardQty(${p.id_producto}, -1)"
                    class="w-6 h-6 sm:w-7 sm:h-7 rounded-lg bg-white border border-pink-200 text-xs font-bold text-soul-dark hover:bg-pink-50">-</button>
                  <input type="number" id="pastry-qty-${p.id_producto}" inputmode="numeric" min="1" step="1" value="1"
                    oninput="updatePastryCardCalculation(${p.id_producto})"
                    class="w-12 sm:w-16 px-1.5 sm:px-2 py-1 rounded-lg bg-white border border-pink-200 text-center text-xs font-bold text-soul-dark focus:outline-none focus:ring-2 focus:ring-soul-pink" />
                  <button type="button" onclick="stepPastryCardQty(${p.id_producto}, 1)"
                    class="w-6 h-6 sm:w-7 sm:h-7 rounded-lg bg-white border border-pink-200 text-xs font-bold text-soul-dark hover:bg-pink-50">+</button>
                </div>
              </div>
              <div id="pastry-calc-detail-${p.id_producto}" class="text-[10px] sm:text-[11px] text-gray-600">
                Subtotal: <strong>${formatCOP(initialCalc.subtotalBruto)}</strong> ·
                <span class="text-soul-strawberry font-medium">35% desde ${PASTRY_BULK_MIN_QTY} uds. (faltan ${PASTRY_BULK_MIN_QTY - 1})</span>
              </div>
            </div>

            <div class="pt-2 border-t border-pink-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <span class="block text-[9px] sm:text-[10px] uppercase font-bold text-gray-400">Total</span>
                <span id="pastry-total-${p.id_producto}" class="text-sm sm:text-lg font-bold text-soul-strawberry">${formatCOP(initialCalc.subtotalFinal)}</span>
              </div>
              <button type="button" onclick="addPastryProductToCartFromCard(${p.id_producto}, this)"
                class="w-full sm:w-auto px-3 py-2 sm:px-3.5 rounded-full bg-soul-pink hover:bg-soul-strawberry text-white text-[11px] sm:text-xs font-semibold shadow-sm transition">
                + Agregar
              </button>
            </div>
          </div>
        </div>`;
    }

    return `
      <div class="group bg-white rounded-2xl sm:rounded-3xl overflow-hidden border border-pink-100 shadow-sm hover:shadow-md transition flex flex-col min-w-0">
        <div class="catalog-media-box relative">
          ${imageBlock}
          <span class="absolute top-2 left-2 sm:top-3 sm:left-3 px-2 py-0.5 sm:px-2.5 sm:py-1 rounded-full text-[10px] sm:text-[11px] font-semibold bg-white/90 text-soul-strawberry shadow-sm pointer-events-none">
            ${escapeHtml(catName)}
          </span>
        </div>
        <div class="p-3 sm:p-4 flex-1 flex flex-col justify-between min-w-0">
          <div>
            <h3 class="font-semibold text-xs sm:text-base text-soul-dark line-clamp-2">${escapeHtml(p.nombre)}</h3>
            <div class="mt-1">
              ${isOutOfStock
                ? `<span class="out-of-stock-tag">bajo pedido / fabricación 3D</span>`
                : `<p class="text-[11px] sm:text-xs text-gray-400">Disponibles: ${stockNum} uds.</p>`}
            </div>
            ${kitContentsHtml}
          </div>
          <div class="mt-3 sm:mt-4 pt-2.5 sm:pt-3 border-t border-pink-50 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <span class="text-sm sm:text-lg font-bold text-soul-strawberry">${formatCOP(p.precio_venta)}</span>
            <button onclick="addToCart(${p.id_producto}, this)"
              class="w-full sm:w-auto px-3 py-1.5 sm:px-3.5 sm:py-2 rounded-full bg-soul-pink hover:bg-soul-strawberry text-white text-[11px] sm:text-xs font-semibold shadow-sm transition">
              ${isOutOfStock ? "+ Encargar" : "+ Agregar"}
            </button>
          </div>
        </div>
      </div>`;
  }).join("");
}

function toggleCartDrawer(open) {
  const drawer = document.getElementById("cart-drawer");
  if (!drawer) return;
  if (open) {
    renderCartDrawer();
    drawer.classList.remove("hidden");
  } else {
    drawer.classList.add("hidden");
  }
}

function saveCart() {
  safeSetStorage("gs_studio_cart", JSON.stringify(cart));
  updateCartBadge();
}

function updateCartBadge() {
  const totalQty = cart.reduce((acc, item) => acc + Number(item.cantidad || 0), 0);
  const badge = document.getElementById("cart-count-badge");
  if (badge) badge.textContent = totalQty;

  const floatingWrap = document.getElementById("floating-bottom-cart-wrap");
  const floatingSummary = document.getElementById("floating-cart-summary");
  const storeView = document.getElementById("view-store");
  const isStoreVisible = storeView && !storeView.classList.contains("hidden");

  if (floatingWrap) {
    if (totalQty > 0 && isStoreVisible) {
      const totalEstimated = cart.reduce((acc, item) => {
        const prodInfo = allProducts.find((p) => Number(p.id_producto) === Number(item.id_producto));
        const catId = prodInfo ? Number(prodInfo.id_categoria) : Number(item.id_categoria || 0);
        const unitPrice = prodInfo ? Number(prodInfo.precio_venta) : Number(item.precio_venta || 0);
        const calc = calculateProductLinePricing({ id_categoria: catId, precio_venta: unitPrice }, item.cantidad);
        return acc + calc.subtotalFinal;
      }, 0);

      if (floatingSummary) {
        const udLabel = totalQty === 1 ? "1 ud" : `${totalQty} uds`;
        floatingSummary.textContent = `${udLabel} · ${formatCOP(totalEstimated)}`;
      }
      floatingWrap.classList.remove("hidden");
    } else {
      floatingWrap.classList.add("hidden");
    }
  }
}

function addToCart(idProducto, btnElement, requestedQty = 1) {
  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  if (!prod || !isStoreDisplayableProduct(prod)) return;

  const isPastry = isPastryProduct(prod);
  const stockActual = Number(prod.stock_actual || 0);
  const isOnOrder = stockActual <= 0;
  const hasLimitedStock = !isPastry && stockActual > 0;
  const maxAllowed = hasLimitedStock ? stockActual : 9999;

  const existing = cart.find((c) => Number(c.id_producto) === Number(idProducto));
  const currentQty = existing ? Number(existing.cantidad || 0) : 0;
  const addAmount = Math.max(1, Number(requestedQty || 1));
  const targetQty = currentQty + addAmount;

  if (hasLimitedStock && targetQty > maxAllowed) {
    alert(`Solo hay ${maxAllowed} unidades disponibles de ${prod.nombre}.`);
    return;
  }

  if (existing) {
    existing.cantidad = targetQty;
    existing.id_categoria = Number(prod.id_categoria);
    existing.precio_venta = Number(prod.precio_venta);
    existing.max_stock = maxAllowed;
    existing.por_encargo = isOnOrder;
  } else {
    cart.push({
      id_producto: prod.id_producto,
      id_categoria: Number(prod.id_categoria),
      nombre: prod.nombre,
      precio_venta: Number(prod.precio_venta),
      cantidad: addAmount,
      max_stock: maxAllowed,
      por_encargo: isOnOrder
    });
  }

  saveCart();
  pulseCartBadge();

  const lineCalc = calculateProductLinePricing(
    { id_categoria: prod.id_categoria, precio_venta: prod.precio_venta },
    existing ? existing.cantidad : addAmount
  );
  const toastMsg = lineCalc.discountApplied
    ? `${prod.nombre} (35% dto. 30+ uds. activo)`
    : isOnOrder
    ? `${prod.nombre} (bajo pedido / fabricación 3D · x${addAmount})`
    : `${prod.nombre} (x${addAmount})`;
  showCartToast(toastMsg);

  if (btnElement) {
    const defaultBtnLabel = isOnOrder && !isPastry ? "+ Encargar" : "+ Agregar";
    btnElement.textContent = "Agregado";
    btnElement.style.backgroundColor = "#059669";
    if (btnElement._resetTimer) clearTimeout(btnElement._resetTimer);
    btnElement._resetTimer = setTimeout(() => {
      btnElement.textContent = defaultBtnLabel;
      btnElement.style.backgroundColor = "";
    }, 1100);
  }
}

function updateCartQty(idProducto, delta) {
  const idx = cart.findIndex((c) => Number(c.id_producto) === Number(idProducto));
  if (idx === -1) return;

  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  const isPastry = isPastryProduct(prod || cart[idx]);
  const stockActual = prod ? Number(prod.stock_actual || 0) : Number(cart[idx].max_stock || 9999);
  const hasLimitedStock = !isPastry && stockActual > 0;
  const maxAllowed = hasLimitedStock ? stockActual : 9999;

  const nextQty = Number(cart[idx].cantidad || 0) + Number(delta || 0);
  if (nextQty <= 0) {
    cart.splice(idx, 1);
  } else if (!hasLimitedStock || nextQty <= maxAllowed) {
    cart[idx].cantidad = nextQty;
    cart[idx].max_stock = maxAllowed;
  } else {
    alert(`Stock máximo disponible: ${maxAllowed} uds.`);
  }

  saveCart();
  renderCartDrawer();
}

function renderCartDrawer() {
  const container = document.getElementById("cart-items-container");
  const totalEl = document.getElementById("cart-total-amount");
  if (!container || !totalEl) return;

  if (cart.length === 0) {
    container.innerHTML = `<div class="text-center py-12 text-gray-400 text-sm">Tu bolsa está vacía. Agrega tus productos favoritos desde el catálogo.</div>`;
    totalEl.textContent = "$0";
    return;
  }

  let total = 0;
  container.innerHTML = cart.map((item) => {
    const prodInfo = allProducts.find((p) => Number(p.id_producto) === Number(item.id_producto));
    const catId = prodInfo ? Number(prodInfo.id_categoria) : Number(item.id_categoria || 0);
    const unitPrice = prodInfo ? Number(prodInfo.precio_venta) : Number(item.precio_venta || 0);
    const isOnOrder = prodInfo ? Number(prodInfo.stock_actual || 0) <= 0 : Boolean(item.por_encargo);
    const calc = calculateProductLinePricing({ id_categoria: catId, precio_venta: unitPrice }, item.cantidad);
    total += calc.subtotalFinal;

    const isKitItem = catId === KIT_CATEGORY_ID;
    const kitItems = isKitItem ? (kitContentsMap.get(Number(item.id_producto)) || []) : [];
    const kitSummary = kitItems.length
      ? `<p class="text-[11px] text-gray-500 mt-0.5 line-clamp-2">Incluye: ${kitItems.map((k) => escapeHtml(k.nombre)).join(", ")}</p>`
      : "";

    const bulkBadge = calc.discountApplied
      ? `<p class="text-[11px] font-bold text-emerald-700 mt-0.5">35% dto. lote (30+ uds.): ahorras ${formatCOP(calc.discountAmount)}</p>`
      : calc.isPastry
      ? `<p class="text-[10px] text-gray-500 mt-0.5">35% dto. desde ${PASTRY_BULK_MIN_QTY} uds. de este producto</p>`
      : "";

    const orderTagHtml = isOnOrder
      ? `<div class="mt-1"><span class="out-of-stock-tag">bajo pedido / fabricación 3D</span></div>`
      : "";

    const priceLine = calc.discountApplied
      ? `<p class="text-xs font-bold text-soul-strawberry">${formatCOP(calc.subtotalFinal)} <span class="line-through text-gray-400 font-normal">${formatCOP(calc.subtotalBruto)}</span></p>`
      : `<p class="text-xs text-soul-strawberry font-medium">${formatCOP(unitPrice)} c/u · Total: <strong>${formatCOP(calc.subtotalFinal)}</strong></p>`;

    return `
      <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-soul-cream border border-pink-100">
        <div class="flex-1 min-w-0">
          <p class="font-semibold text-sm text-soul-dark truncate">${escapeHtml(item.nombre)}</p>
          ${orderTagHtml}
          ${priceLine}
          ${bulkBadge}
          ${kitSummary}
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <button onclick="updateCartQty(${item.id_producto}, -1)" class="w-7 h-7 rounded-full bg-white border border-pink-200 text-sm font-bold">-</button>
          <span class="text-sm font-bold w-5 text-center">${item.cantidad}</span>
          <button onclick="updateCartQty(${item.id_producto}, 1)" class="w-7 h-7 rounded-full bg-white border border-pink-200 text-sm font-bold">+</button>
        </div>
      </div>`;
  }).join("");

  totalEl.textContent = formatCOP(total);
}

async function submitCartToWhatsApp() {
  if (cart.length === 0) {
    alert("Agrega al menos un producto antes de enviar el pedido.");
    return;
  }

  if (!sb) {
    alert("No hay conexión disponible con el servidor en este momento.");
    return;
  }

  const name = (document.getElementById("checkout-name")?.value || "").trim();
  const phone = (document.getElementById("checkout-phone")?.value || "").trim();
  const address = (document.getElementById("checkout-address")?.value || "").trim();

  if (!name || !phone) {
    alert("Por favor escribe tu nombre y tu número de WhatsApp para coordinar la entrega.");
    return;
  }

  const computedLines = cart.map((i) => {
    const prodInfo = allProducts.find((p) => Number(p.id_producto) === Number(i.id_producto));
    const catId = prodInfo ? Number(prodInfo.id_categoria) : Number(i.id_categoria || 0);
    const unitPrice = prodInfo ? Number(prodInfo.precio_venta) : Number(i.precio_venta || 0);
    const isOnOrder = prodInfo ? Number(prodInfo.stock_actual || 0) <= 0 : Boolean(i.por_encargo);
    const calc = calculateProductLinePricing({ id_categoria: catId, precio_venta: unitPrice }, i.cantidad);
    return {
      ...i,
      id_categoria: catId,
      precio_venta: unitPrice,
      por_encargo: isOnOrder,
      calc
    };
  });

  const total = computedLines.reduce((acc, line) => acc + line.calc.subtotalFinal, 0);

  const { data: pedido, error: errPedido } = await sb
    .from("pedidos_web")
    .insert({
      cliente_nombre: name,
      cliente_telefono: phone,
      cliente_direccion: address || null,
      estado: "pendiente",
      total: total
    })
    .select()
    .single();

  if (errPedido) {
    alert("Error registrando el pedido: " + errPedido.message);
    return;
  }

  const detallesPayload = computedLines.map((line) => ({
    id_pedido: pedido.id_pedido,
    id_producto: line.id_producto,
    cantidad: line.cantidad,
    precio_unitario: line.calc.effectiveUnitPrice
  }));

  await sb.from("detalle_pedidos_web").insert(detallesPayload);

  const lineasProductos = computedLines
    .map((line) => {
      const orderTag = line.por_encargo ? " [bajo pedido / fabricación 3D]" : "";
      if (line.calc.discountApplied) {
        return `- ${line.nombre}${orderTag} x${line.cantidad} (35% dto. lote 30+ uds.: antes ${formatCOP(line.calc.subtotalBruto)}) -> ${formatCOP(line.calc.subtotalFinal)}`;
      }
      return `- ${line.nombre}${orderTag} x${line.cantidad} - ${formatCOP(line.calc.subtotalFinal)}`;
    })
    .join("\n");

  const textoWA =
    `NUEVO PEDIDO WEB #${pedido.id_pedido} - GS CREATIVE STUDIO (@bygsstudio)\n\n` +
    `*Cliente:* ${name}\n` +
    `*Telefono:* ${phone}\n` +
    (address ? `*Entrega / Notas:* ${address}\n` : "") +
    `\n*Detalle del pedido:*\n${lineasProductos}\n\n` +
    `*Total:* ${formatCOP(total)}\n\n` +
    `Hola GS Creative Studio, quiero confirmar este pedido y coordinar detalles de producción.`;

  const waNumber = cfg.WHATSAPP_NUMBER || "573019326081";
  const waUrl = `https://wa.me/${waNumber}?text=${encodeURIComponent(textoWA)}`;

  cart = [];
  saveCart();
  toggleCartDrawer(false);
  window.open(waUrl, "_blank");
}

async function handleAdminLogin(e) {
  e.preventDefault();
  const email = (document.getElementById("admin-email")?.value || "").trim();
  const password = document.getElementById("admin-password")?.value || "";
  const errEl = document.getElementById("admin-login-error");

  if (!sb) {
    if (errEl) {
      errEl.textContent = "Cliente de Supabase no inicializado.";
      errEl.classList.remove("hidden");
    }
    return;
  }

  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error) {
    if (errEl) {
      errEl.textContent = "Credenciales incorrectas: " + error.message;
      errEl.classList.remove("hidden");
    }
    return;
  }
  if (errEl) errEl.classList.add("hidden");
  currentUser = data.user;
  await showAdminDashboard();
}

async function handleAdminLogout() {
  if (sb && sb.auth) {
    await sb.auth.signOut();
  }
  currentUser = null;
  document.getElementById("admin-dashboard")?.classList.add("hidden");
  document.getElementById("admin-login-box")?.classList.remove("hidden");
}

async function showAdminDashboard() {
  document.getElementById("admin-login-box")?.classList.add("hidden");
  document.getElementById("admin-dashboard")?.classList.remove("hidden");
  await refreshAllAdminData();
}

function toggleAdminSidebarMenu(open) {
  const drawer = document.getElementById("admin-sidebar-drawer");
  if (!drawer) return;
  if (open) {
    drawer.classList.remove("hidden");
  } else {
    drawer.classList.add("hidden");
  }
}

function selectAdminTabFromMenu(tabName) {
  switchAdminTab(tabName);
  toggleAdminSidebarMenu(false);
}

function switchAdminTab(tabName) {
  document.querySelectorAll(".admin-panel").forEach((p) => p.classList.add("hidden"));
  const target = document.getElementById(`panel-${tabName}`);
  if (target) target.classList.remove("hidden");

  document.querySelectorAll(".admin-tab").forEach((b) => {
    const isSideItem = b.classList.contains("admin-side-item");
    if (isSideItem) {
      b.className = "admin-tab admin-side-item w-full text-left px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-white text-gray-700 border border-pink-100 hover:bg-soul-pastel transition flex items-center justify-between";
    } else {
      b.className = "admin-tab px-3 sm:px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white text-gray-700 border border-pink-100 hover:bg-soul-pastel transition";
    }
  });

  const activeTab = document.getElementById(`tab-${tabName}`);
  if (activeTab) {
    const isSideItem = activeTab.classList.contains("admin-side-item");
    if (isSideItem) {
      activeTab.className = "admin-tab admin-side-item w-full text-left px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold bg-soul-pink text-white shadow-sm transition flex items-center justify-between";
    } else {
      activeTab.className = "admin-tab px-3 sm:px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-soul-pink text-white shadow-sm transition";
    }
  }

  if (tabName === "inventario") {
    renderInventoryValuationKPIs();
    renderAdminInventory();
  } else if (tabName === "insumos") {
    renderAdminInsumos();
  } else if (tabName === "kits") {
    loadKitsAndRecipes();
  } else if (tabName === "categorias") {
    renderAdminCategoriesSection();
  } else if (tabName === "clientes") {
    renderClientsSection();
  } else if (tabName === "facturas") {
    renderFacturasSection();
  } else if (tabName === "creditos") {
    renderCreditsSection();
  } else if (tabName === "estrella") {
    renderProductsAndCombosSection();
  }
}

async function refreshAllAdminData() {
  await loadCatalogData();
  renderBrandFilterOptions();
  renderStoreCatalog();
  renderInventoryValuationKPIs();
  renderAdminInventory();
  renderAdminInsumos();
  renderAdminCategoriesSection();
  renderFacturasSection();
  renderCreditsSection();

  await Promise.allSettled([
    loadPendingOrdersAndSales(),
    loadKitsAndRecipes(),
    loadClientsData(),
    loadAbonosData(),
    loadSalesForAnalytics()
  ]);

  renderFacturasSection();
  renderCreditsSection();
}

async function loadPendingOrdersAndSales() {
  if (!sb) return;
  try {
    const { data: pedidos } = await sb
      .from("pedidos_web")
      .select("*, detalle_pedidos_web(*, productos(nombre, id_categoria, precio_venta))")
      .eq("estado", "pendiente")
      .order("fecha_creacion", { ascending: false });

    const pendingList = pedidos || [];
    const tabPending = document.getElementById("tab-pending-count");
    if (tabPending) tabPending.textContent = pendingList.length;

    const navBadge = document.getElementById("badge-pending-nav");
    if (navBadge) {
      navBadge.textContent = pendingList.length;
      navBadge.classList.toggle("hidden", pendingList.length === 0);
    }

    const container = document.getElementById("admin-pending-orders-list");
    if (container) {
      if (pendingList.length === 0) {
        container.innerHTML = `<p class="text-sm text-gray-400 py-4">No hay pedidos web pendientes por aprobar.</p>`;
      } else {
        container.innerHTML = pendingList.map((ped) => {
          let computedOrderTotal = 0;
          const itemsHtml = (ped.detalle_pedidos_web || [])
            .map((d) => {
              const catId = d.productos?.id_categoria;
              const calc = calculateProductLinePricing(
                { id_categoria: catId, precio_unitario: d.precio_unitario },
                d.cantidad
              );
              computedOrderTotal += calc.subtotalFinal;
              const tag = calc.discountApplied ? " · 35% dto. lote (30+ uds.)" : "";
              return `<li>- ${escapeHtml(d.productos?.nombre || "Producto")} x${d.cantidad} (${formatCOP(calc.subtotalFinal)}${tag})</li>`;
            })
            .join("");

          const displayTotal = computedOrderTotal > 0 ? computedOrderTotal : Number(ped.total || 0);

          return `
            <div class="p-4 rounded-2xl bg-soul-cream border border-pink-200 flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div>
                <div class="flex flex-wrap items-center gap-2">
                  <span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-amber-100 text-amber-800">Pedido #${ped.id_pedido}</span>
                  <span class="font-bold text-soul-dark">${escapeHtml(ped.cliente_nombre)}</span>
                  <span class="text-xs text-gray-500">Tel: ${escapeHtml(ped.cliente_telefono)}</span>
                </div>
                ${ped.cliente_direccion ? `<p class="text-xs text-gray-500 mt-1">Entrega: ${escapeHtml(ped.cliente_direccion)}</p>` : ""}
                <ul class="mt-2 text-xs text-gray-700 space-y-0.5">${itemsHtml}</ul>
                <p class="mt-2 font-bold text-soul-strawberry">Total: ${formatCOP(displayTotal)}</p>
              </div>
              <div class="flex flex-wrap items-center gap-2">
                <select id="pay-type-ped-${ped.id_pedido}" class="px-3 py-2 rounded-xl border border-pink-200 bg-white text-xs font-semibold">
                  <option value="contado">Contado (Paid)</option>
                  <option value="credito">Crédito</option>
                </select>
                <button onclick="approveWebOrder(${ped.id_pedido})"
                  class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm">
                  Aprobar y Facturar
                </button>
                <button onclick="rejectWebOrder(${ped.id_pedido})"
                  class="px-3 py-2 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold">
                  Rechazar
                </button>
              </div>
            </div>`;
        }).join("");
      }
    }

    const { data: ventas, error: errVentas } = await sb
      .from("ventas")
      .select("id_venta, fecha, tipo_pago, total_venta, id_cliente, clientes(nombre), detalle_ventas(id_detalle, id_producto, cantidad, precio_unitario, subtotal, productos(nombre, costo_produccion, id_categoria))")
      .order("id_venta", { ascending: false });

    if (errVentas) {
      console.error("Error cargando ventas en Pedidos Web:", errVentas);
    } else if (Array.isArray(ventas)) {
      allSalesCache = ventas;
      renderFacturasSection();
    }

    const tbody = document.getElementById("admin-sales-history-body");
    if (tbody) {
      tbody.innerHTML = (allSalesCache || []).slice(0, 15).map((v) => {
        const total = getSaleTotalAmount(v);
        const fechaStr = new Date(v.fecha).toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
        const vJson = encodeURIComponent(JSON.stringify(v));
        return `
          <tr>
            <td class="p-3 font-bold text-soul-strawberry">#${v.id_venta}</td>
            <td class="p-3 text-gray-600">${fechaStr}</td>
            <td class="p-3 font-medium">${escapeHtml(v.clientes?.nombre || "Cliente")}</td>
            <td class="p-3"><span class="px-2 py-0.5 rounded-full text-xs ${v.tipo_pago === "contado" ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}">${v.tipo_pago}</span></td>
            <td class="p-3 font-bold">${formatCOP(total)}</td>
            <td class="p-3 text-right">
              <button onclick="openInvoiceModal('${vJson}')" class="px-3 py-1 rounded-lg bg-soul-pastel text-soul-strawberry text-xs font-semibold hover:bg-pink-100">
                Ver Factura
              </button>
            </td>
          </tr>`;
      }).join("");
    }
  } catch (err) {
    console.error("Error en loadPendingOrdersAndSales:", err);
  }
}

async function approveWebOrder(idPedido) {
  if (!sb) return;
  const tipoPago = document.getElementById(`pay-type-ped-${idPedido}`)?.value || "contado";
  const { data, error } = await sb.rpc("aprobar_pedido_web", {
    p_id_pedido: idPedido,
    p_tipo_pago: tipoPago
  });

  if (error) {
    alert("Error aprobando pedido: " + error.message);
    return;
  }

  try {
    const { data: dets } = await sb
      .from("detalle_ventas")
      .select("id_detalle, id_producto, cantidad, precio_unitario")
      .eq("id_venta", data.id_venta);

    for (const det of dets || []) {
      const prod = allProducts.find((p) => Number(p.id_producto) === Number(det.id_producto));
      if (prod && isPastryProduct(prod) && Number(det.cantidad) >= PASTRY_BULK_MIN_QTY) {
        const calc = calculateProductLinePricing(
          { id_categoria: prod.id_categoria, precio_unitario: det.precio_unitario },
          det.cantidad
        );
        if (calc.discountApplied && Math.abs(Number(det.precio_unitario) - calc.effectiveUnitPrice) > 0.01) {
          await sb
            .from("detalle_ventas")
            .update({ precio_unitario: calc.effectiveUnitPrice })
            .eq("id_detalle", det.id_detalle);
        }
      }
    }
  } catch (syncErr) {
    console.warn("Sincronización de descuento por volumen en factura:", syncErr);
  }

  alert(`Pedido #${idPedido} aprobado. Se generó automáticamente la Factura #${data.id_venta} y se descontó el inventario.`);
  await refreshAllAdminData();
}

async function rejectWebOrder(idPedido) {
  if (!sb) return;
  if (!confirm(`⚠️ Confirmación obligatoria:\n\n¿Seguro que deseas rechazar y descartar el Pedido Web #${idPedido}?\nEsta acción marcará el pedido como rechazado y no se facturará.`)) return;
  await sb
    .from("pedidos_web")
    .update({ estado: "rechazado", fecha_resolucion: new Date().toISOString() })
    .eq("id_pedido", idPedido);
  await loadPendingOrdersAndSales();
}

function buildInvoiceHTML(v) {
  const fechaStr = new Date(v.fecha).toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
  const detalles = Array.isArray(v?.detalle_ventas) ? v.detalle_ventas : [];
  const total = detalles.length > 0
    ? detalles.reduce((acc, d) => acc + Number(d.cantidad || 0) * Number(d.precio_unitario || 0), 0)
    : Number(v?.total_venta || 0);

  const rows = detalles.map((d) => {
    const sub = Number(d.cantidad || 0) * Number(d.precio_unitario || 0);
    return `
      <tr class="border-b border-pink-100">
        <td style="padding: 10px 12px; vertical-align: middle; line-height: 1.35;" class="text-sm text-gray-800">${escapeHtml(d.productos?.nombre || "Producto")}</td>
        <td style="padding: 10px 12px; vertical-align: middle; line-height: 1.35;" class="text-sm text-center text-gray-800">${d.cantidad}</td>
        <td style="padding: 10px 12px; vertical-align: middle; line-height: 1.35;" class="text-sm text-right text-gray-800">${formatCOP(d.precio_unitario)}</td>
        <td style="padding: 10px 12px; vertical-align: middle; line-height: 1.35;" class="text-sm text-right font-semibold text-gray-900">${formatCOP(sub)}</td>
      </tr>`;
  }).join("");

  return `
    <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 28px;">
      <div style="width: 64px; height: 64px; display: flex; flex-direction: column; align-items: center; justify-content: center; text-align: center;" class="rounded-2xl bg-soul-pastel">
        <span style="display: block; line-height: 1.08;" class="font-brand text-soul-strawberry font-bold text-base">GS<br>Studio</span>
      </div>
      <div class="text-right">
        <h2 style="line-height: 1.15;" class="text-2xl font-bold tracking-wide text-gray-800">INVOICE</h2>
        <p style="line-height: 1.35; margin-top: 2px;" class="text-sm text-gray-500">#${v.id_venta}</p>
        <p style="line-height: 1.35;" class="text-xs text-gray-400">Issued ${fechaStr}</p>
      </div>
    </div>

    <div class="grid grid-cols-2 gap-4 mb-6 text-sm">
      <div>
        <p class="text-[10px] font-bold uppercase text-gray-400 mb-0.5">FROM</p>
        <p class="font-bold text-gray-800">GS CREATIVE STUDIO</p>
        <p class="text-gray-600">@bygsstudio</p>
        <p class="text-gray-600">+57 301 9326081</p>
        <p class="text-gray-500 text-xs">linktr.ee/GScstudio</p>
      </div>
      <div>
        <p class="text-[10px] font-bold uppercase text-gray-400 mb-0.5">BILL TO</p>
        <p class="font-bold text-gray-800">${escapeHtml(v.clientes?.nombre || "Cliente")}</p>
      </div>
    </div>

    <table style="border-collapse: collapse;" class="w-full border border-pink-200 mb-4">
      <thead>
        <tr class="bg-pink-200 text-soul-dark text-xs font-bold">
          <th style="padding: 10px 12px; vertical-align: middle; line-height: 1.3;" class="text-left">Description</th>
          <th style="padding: 10px 12px; vertical-align: middle; line-height: 1.3;" class="text-center">QTY</th>
          <th style="padding: 10px 12px; vertical-align: middle; line-height: 1.3;" class="text-right">Price, COP</th>
          <th style="padding: 10px 12px; vertical-align: middle; line-height: 1.3;" class="text-right">Amount, COP</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>

    <div style="display: flex; justify-content: flex-end;">
      <div style="width: 230px;">
        <div style="display: flex; justify-content: space-between; align-items: center; min-height: 44px; padding: 10px 14px; line-height: 1.25;" class="border border-pink-200 font-bold">
          <span style="display: inline-flex; align-items: center; line-height: 1.2;" class="text-sm text-gray-800">Total</span>
          <span style="display: inline-flex; align-items: center; line-height: 1.2;" class="text-base text-soul-strawberry">${formatCOP(total)}</span>
        </div>
        <div style="margin-top: 10px; display: flex; justify-content: flex-end;">
          <span style="display: inline-flex; align-items: center; justify-content: center; min-height: 30px; padding: 6px 14px; line-height: 1.2; text-align: center;" class="rounded border border-pink-200 text-xs font-semibold text-gray-700">
            ${v.tipo_pago === "contado" ? "Paid" : "Crédito"}
          </span>
        </div>
      </div>
    </div>
  `;
}

function openInvoiceModal(encodedSale) {
  const v = JSON.parse(decodeURIComponent(encodedSale));
  currentModalSaleId = v.id_venta;
  const invEl = document.getElementById("printable-invoice");
  if (invEl) invEl.innerHTML = buildInvoiceHTML(v);
  const modal = document.getElementById("invoice-modal");
  if (modal) {
    modal.classList.remove("hidden");
    modal.scrollTop = 0;
  }
  syncBodyModalScrollLock();
}

function openInvoiceById(idVenta) {
  const sale = allSalesCache.find((v) => Number(v.id_venta) === Number(idVenta));
  if (!sale) return;
  currentModalSaleId = sale.id_venta;
  const invEl = document.getElementById("printable-invoice");
  if (invEl) invEl.innerHTML = buildInvoiceHTML(sale);
  const modal = document.getElementById("invoice-modal");
  if (modal) {
    modal.classList.remove("hidden");
    modal.scrollTop = 0;
  }
  syncBodyModalScrollLock();
}

function closeInvoiceModal() {
  document.getElementById("invoice-modal")?.classList.add("hidden");
  syncBodyModalScrollLock();
}

async function captureInvoiceCanvas(domElement) {
  if (typeof window.html2canvas === "undefined") {
    throw new Error("La librería de imagen aún está cargando. Intenta de nuevo en un segundo.");
  }
  return await window.html2canvas(domElement, {
    scale: 2,
    backgroundColor: "#ffffff",
    useCORS: true,
    onclone: (clonedDoc) => {
      const clonedInvoice = clonedDoc.getElementById("printable-invoice");
      if (clonedInvoice) {
        clonedInvoice.style.padding = "28px";
        clonedInvoice.style.boxSizing = "border-box";
      }
    }
  });
}

function canvasToImageBlob(canvas, mimeType = "image/png", quality = 0.95) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (blob) {
          resolve(blob);
        } else {
          reject(new Error("No se pudo generar el archivo de imagen de la factura."));
        }
      },
      mimeType,
      quality
    );
  });
}

function triggerBlobFileDownload(blob, filename) {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = filename;
  link.href = objectUrl;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1500);
}

async function downloadCurrentModalInvoice(format = "png") {
  const target = document.getElementById("printable-invoice");
  if (!target) return;

  const normalizedFmt = String(format || "png").toLowerCase() === "jpg" ? "jpg" : "png";
  const mimeType = normalizedFmt === "jpg" ? "image/jpeg" : "image/png";
  const filename = `Factura_GS_Creative_Studio_${currentModalSaleId || "comprobante"}.${normalizedFmt}`;

  try {
    const canvas = await captureInvoiceCanvas(target);
    const blob = await canvasToImageBlob(canvas, mimeType, 0.95);
    triggerBlobFileDownload(blob, filename);
    showCartToast(`Imagen ${normalizedFmt.toUpperCase()} guardada`);
  } catch (err) {
    alert(err.message || "No se pudo guardar la imagen de la factura.");
  }
}

async function shareCurrentModalInvoice() {
  const target = document.getElementById("printable-invoice");
  if (!target) return;

  const shareBtn = document.getElementById("btn-share-modal-invoice");
  const originalLabel = shareBtn ? shareBtn.textContent : "";
  if (shareBtn) {
    shareBtn.disabled = true;
    shareBtn.textContent = "⏳ Preparando...";
  }

  const filename = `Factura_GS_Creative_Studio_${currentModalSaleId || "comprobante"}.png`;
  const shareTitle = `Factura #${currentModalSaleId || ""} — GS Creative Studio`;
  const shareText = `Comprobante de compra GS Creative Studio #${currentModalSaleId || ""}`;

  try {
    const canvas = await captureInvoiceCanvas(target);
    const blob = await canvasToImageBlob(canvas, "image/png", 0.95);
    const imageFile = new File([blob], filename, { type: "image/png" });

    const canShareFile =
      typeof navigator !== "undefined" &&
      typeof navigator.share === "function" &&
      (typeof navigator.canShare !== "function" || navigator.canShare({ files: [imageFile] }));

    if (canShareFile) {
      await navigator.share({
        title: shareTitle,
        text: shareText,
        files: [imageFile]
      });
      return;
    }

    triggerBlobFileDownload(blob, filename);
    alert(
      "Tu navegador o equipo no permite compartir archivos de imagen directamente desde la web.\n\n" +
      `✅ Se descargó automáticamente la imagen "${filename}" en tu dispositivo para que puedas adjuntarla y enviarla por WhatsApp o cualquier app.`
    );
  } catch (err) {
    if (err && err.name === "AbortError") {
      return;
    }
    alert("No se pudo compartir la imagen de la factura: " + (err?.message || "Error desconocido"));
  } finally {
    if (shareBtn) {
      shareBtn.disabled = false;
      shareBtn.textContent = originalLabel;
    }
  }
}

function handleAutocompleteKeydown(event, dropdownId) {
  const box = document.getElementById(dropdownId);
  if (!box || box.classList.contains("hidden")) return;

  const items = Array.from(box.querySelectorAll(".autocomplete-item"));
  if (items.length === 0) return;

  const currentIdx = items.findIndex((el) => el.classList.contains("active"));

  if (event.key === "ArrowDown") {
    event.preventDefault();
    const nextIdx = currentIdx < items.length - 1 ? currentIdx + 1 : 0;
    items.forEach((el, i) => el.classList.toggle("active", i === nextIdx));
    items[nextIdx]?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "ArrowUp") {
    event.preventDefault();
    const prevIdx = currentIdx > 0 ? currentIdx - 1 : items.length - 1;
    items.forEach((el, i) => el.classList.toggle("active", i === prevIdx));
    items[prevIdx]?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter") {
    const targetItem = currentIdx >= 0 ? items[currentIdx] : items[0];
    if (targetItem) {
      event.preventDefault();
      targetItem.click();
    }
  } else if (event.key === "Escape") {
    event.preventDefault();
    box.classList.add("hidden");
  }
}

function setupPosAutocompleteListeners() {
  document.addEventListener("click", (e) => {
    const clientWrap = document.getElementById("pos-client-wrapper");
    const prodWrap = document.getElementById("pos-product-wrapper");
    const editInvClientWrap = document.getElementById("edit-invoice-client-wrapper");
    const newProdInsumoWrap = document.getElementById("new-prod-insumo-search-wrapper");
    if (newProdInsumoWrap && !newProdInsumoWrap.contains(e.target)) {
      document.getElementById("new-prod-insumo-suggestions")?.classList.add("hidden");
    }
    if (clientWrap && !clientWrap.contains(e.target)) {
      document.getElementById("pos-client-suggestions")?.classList.add("hidden");
    }
    if (prodWrap && !prodWrap.contains(e.target)) {
      document.getElementById("pos-product-suggestions")?.classList.add("hidden");
    }
    if (editInvClientWrap && !editInvClientWrap.contains(e.target)) {
      document.getElementById("edit-invoice-client-suggestions")?.classList.add("hidden");
    }
    document.querySelectorAll(".edit-inv-prod-wrapper").forEach((wrap) => {
      if (!wrap.contains(e.target)) {
        wrap.querySelector(".autocomplete-dropdown")?.classList.add("hidden");
      }
    });
  });
}

function handlePosClientInput() {
  const input = document.getElementById("pos-client-name");
  const box = document.getElementById("pos-client-suggestions");
  if (!input || !box) return;

  const query = normalizeText(input.value);
  if (!query) {
    box.classList.add("hidden");
    return;
  }

  const matches = allClientsCache
    .filter((c) => normalizeText(c.nombre || "").includes(query))
    .slice(0, 8);

  if (matches.length === 0) {
    box.classList.add("hidden");
    return;
  }

  box.innerHTML = matches
    .map((c) => {
      const encodedName = encodeURIComponent(c.nombre || "");
      const segment = escapeHtml(c.categoria_calculada || c.categoria_manual || "Registrado");
      const compras = Number(c.total_compras || 0);
      return `
        <button type="button" class="autocomplete-item" onclick="selectPosClient('${encodedName}')">
          <div class="min-w-0">
            <p class="text-xs sm:text-sm font-semibold text-soul-dark truncate">${escapeHtml(c.nombre)}</p>
            <p class="text-[11px] text-gray-400">${compras} compra(s) previas</p>
          </div>
          <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-soul-pastel text-soul-strawberry whitespace-nowrap">
            ${segment}
          </span>
        </button>`;
    })
    .join("");

  box.classList.remove("hidden");
}

function selectPosClient(encodedName) {
  const name = decodeURIComponent(encodedName);
  const input = document.getElementById("pos-client-name");
  const box = document.getElementById("pos-client-suggestions");
  if (input) input.value = name;
  if (box) box.classList.add("hidden");
}

function handlePosProductInput() {
  const input = document.getElementById("pos-product-search");
  const hiddenId = document.getElementById("pos-selected-product-id");
  const box = document.getElementById("pos-product-suggestions");
  const hint = document.getElementById("pos-selected-product-hint");
  if (!input || !box) return;

  if (hiddenId) hiddenId.value = "";
  if (hint) {
    hint.textContent = "Selecciona un producto de la lista desplegable para agregarlo.";
    hint.className = "text-[11px] text-gray-400 mt-1.5";
  }

  const query = normalizeText(input.value);
  const activeProducts = allProducts.filter((p) => !isHiddenOrArchivedItem(p));

  const matches = query
    ? activeProducts.filter((p) => normalizeText(p.nombre || "").includes(query))
    : activeProducts.slice(0, 12);

  if (matches.length === 0) {
    box.innerHTML = `<div class="p-3 text-xs text-gray-400 text-center">No hay productos activos que coincidan con "${escapeHtml(input.value)}".</div>`;
    box.classList.remove("hidden");
    return;
  }

  box.innerHTML = matches
    .slice(0, 15)
    .map((p) => {
      const stock = Number(p.stock_actual || 0);
      const isOut = stock <= 0;
      const stockBadge = isOut
        ? `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-red-100 text-red-700">Stock: 0 (Bajo pedido)</span>`
        : `<span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700">Stock: ${stock}</span>`;

      return `
        <button type="button" class="autocomplete-item" onclick="selectPosProduct(${p.id_producto})">
          <div class="min-w-0 flex-1">
            <p class="text-xs sm:text-sm font-semibold text-soul-dark truncate">${escapeHtml(p.nombre)}</p>
            <p class="text-xs font-bold text-soul-strawberry">${formatCOP(p.precio_venta)}</p>
          </div>
          <div class="whitespace-nowrap">${stockBadge}</div>
        </button>`;
    })
    .join("");

  box.classList.remove("hidden");
}

function selectPosProduct(idProducto) {
  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  if (!prod || isHiddenOrArchivedItem(prod)) return;

  const input = document.getElementById("pos-product-search");
  const hiddenId = document.getElementById("pos-selected-product-id");
  const box = document.getElementById("pos-product-suggestions");
  const hint = document.getElementById("pos-selected-product-hint");

  if (input) input.value = prod.nombre;
  if (hiddenId) hiddenId.value = String(prod.id_producto);
  if (box) box.classList.add("hidden");
  if (hint) {
    const stock = Number(prod.stock_actual || 0);
    const bulkNote = isPastryProduct(prod) ? " · 35% dto. desde 30 uds." : "";
    const kitNote = isKitProduct(prod) ? "" : "";
    hint.textContent = `Seleccionado: ${prod.nombre} • Precio: ${formatCOP(prod.precio_venta)} • Stock actual: ${stock} uds.${bulkNote}${kitNote}`;
    hint.className = "text-[11px] font-semibold text-soul-strawberry mt-1.5";
  }
}

function addPosItem() {
  const hiddenIdVal = document.getElementById("pos-selected-product-id")?.value;
  const searchVal = normalizeText(document.getElementById("pos-product-search")?.value || "");
  const qty = Number(document.getElementById("pos-product-qty")?.value || 1);

  let prod = null;
  if (hiddenIdVal) {
    prod = allProducts.find((p) => Number(p.id_producto) === Number(hiddenIdVal) && !isHiddenOrArchivedItem(p));
  } else if (searchVal) {
    prod = allProducts.find((p) => !isHiddenOrArchivedItem(p) && normalizeText(p.nombre) === searchVal);
  }

  if (!prod) {
    alert("Por favor busca y selecciona un producto válido de la lista desplegable.");
    return;
  }
  if (qty <= 0) return;

  const existing = posCart.find((i) => Number(i.id_producto) === Number(prod.id_producto));
  if (existing) {
    existing.cantidad += qty;
  } else {
    posCart.push({
      id_producto: prod.id_producto,
      id_categoria: Number(prod.id_categoria),
      nombre: prod.nombre,
      cantidad: qty,
      precio_venta: Number(prod.precio_venta),
      precio_unitario: Number(prod.precio_venta)
    });
  }

  const searchEl = document.getElementById("pos-product-search");
  const hiddenEl = document.getElementById("pos-selected-product-id");
  const qtyEl = document.getElementById("pos-product-qty");
  if (searchEl) searchEl.value = "";
  if (hiddenEl) hiddenEl.value = "";
  if (qtyEl) qtyEl.value = "1";

  const hint = document.getElementById("pos-selected-product-hint");
  if (hint) {
    hint.textContent = "Selecciona un producto de la lista desplegable para agregarlo.";
    hint.className = "text-[11px] text-gray-400 mt-1.5";
  }

  renderPosItems();
}

function removePosItem(index) {
  const item = posCart[index];
  if (!item) return;
  if (!confirm(`¿Quitar "${item.nombre}" (x${item.cantidad}) de la venta actual?`)) return;
  posCart.splice(index, 1);
  renderPosItems();
}

function renderPosItems() {
  const list = document.getElementById("pos-items-list");
  const totalEl = document.getElementById("pos-total-display");
  if (!list || !totalEl) return;

  let total = 0;
  list.innerHTML = posCart.map((item, idx) => {
    const calc = calculateProductLinePricing(item, item.cantidad);
    total += calc.subtotalFinal;
    const discountBadge = calc.discountApplied
      ? `<span class="ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">35% dto.</span>`
      : "";

    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-soul-cream text-xs sm:text-sm gap-2">
        <span class="min-w-0 truncate"><strong>${escapeHtml(item.nombre)}</strong> x${item.cantidad}${discountBadge}</span>
        <div class="flex items-center gap-3 shrink-0">
          <span class="font-bold text-soul-strawberry">${formatCOP(calc.subtotalFinal)}</span>
          <button onclick="removePosItem(${idx})" class="text-red-500 font-bold" title="Quitar producto de la venta">X</button>
        </div>
      </div>`;
  }).join("");
  totalEl.textContent = formatCOP(total);
}

async function submitPosSale() {
  if (!sb) return;
  const clientName = (document.getElementById("pos-client-name")?.value || "").trim() || "Mostrador";
  const payType = document.getElementById("pos-payment-type")?.value || "contado";
  if (posCart.length === 0) {
    alert("Agrega al menos un producto a la venta.");
    return;
  }

  const normalizedItems = posCart.map((item) => {
    const calc = calculateProductLinePricing(item, item.cantidad);
    return {
      id_producto: item.id_producto,
      cantidad: item.cantidad,
      precio_unitario: calc.effectiveUnitPrice
    };
  });

  const { data, error } = await sb.rpc("registrar_venta_pos", {
    p_cliente_nombre: clientName,
    p_tipo_pago: payType,
    p_items: normalizedItems
  });

  if (error) {
    alert("Error registrando venta: " + error.message);
    return;
  }

  alert(`Venta registrada con éxito. Factura #${data.id_venta} creada y stock descontado.`);
  posCart = [];
  const clientEl = document.getElementById("pos-client-name");
  const searchEl = document.getElementById("pos-product-search");
  const hiddenEl = document.getElementById("pos-selected-product-id");
  if (clientEl) clientEl.value = "";
  if (searchEl) searchEl.value = "";
  if (hiddenEl) hiddenEl.value = "";
  renderPosItems();
  await refreshAllAdminData();
}

function setAdminStockFilter(filter, btnEl) {
  adminStockFilter = filter;
  document.querySelectorAll(".inv-filter").forEach((b) => {
    b.className = "inv-filter px-3 py-1.5 rounded-lg text-xs font-semibold bg-gray-100 text-gray-700";
  });
  if (btnEl) {
    btnEl.className = "inv-filter px-3 py-1.5 rounded-lg text-xs font-semibold bg-soul-pink text-white";
  }
  renderAdminInventory();
}

function renderInventoryValuationKPIs() {
  const kpiWrap = document.getElementById("admin-inventory-kpis");
  if (!kpiWrap) return;

  const activeProducts = allProducts.filter((p) => !isHiddenOrArchivedItem(p));
  const totalCostValuation = activeProducts.reduce((sum, p) => {
    const stock = Math.max(0, Number(p.stock_actual || 0));
    const cost = Math.max(0, Number(p.costo_produccion || 0));
    return sum + stock * cost;
  }, 0);

  const totalRetailValuation = activeProducts.reduce((sum, p) => {
    const stock = Math.max(0, Number(p.stock_actual || 0));
    const price = Math.max(0, Number(p.precio_venta || 0));
    return sum + stock * price;
  }, 0);

  const totalUnits = activeProducts.reduce((sum, p) => sum + Math.max(0, Number(p.stock_actual || 0)), 0);

  kpiWrap.innerHTML = `
    <div class="mobile-total-card bg-white rounded-2xl p-4 border border-amber-200 shadow-sm">
      <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-amber-700">📦 Valor Total Inventario (Costo)</p>
      <p class="mobile-total-value text-xl sm:text-2xl font-bold text-amber-800 mt-1">${formatCOP(totalCostValuation)}</p>
      <p class="mobile-total-sub text-[11px] text-gray-500 mt-1">Suma de (stock × costo producción) en ${totalUnits} uds. activas</p>
    </div>

    <div class="mobile-total-card bg-white rounded-2xl p-4 border border-pink-100 shadow-sm">
      <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-soul-strawberry">🏷️ Valor Total Inventario (Venta)</p>
      <p class="mobile-total-value text-xl sm:text-2xl font-bold text-soul-strawberry mt-1">${formatCOP(totalRetailValuation)}</p>
      <p class="mobile-total-sub text-[11px] text-gray-500 mt-1">Suma de (stock × precio venta) en ${activeProducts.length} referencias</p>
    </div>

    <div class="mobile-total-card bg-white rounded-2xl p-4 border border-emerald-200 shadow-sm">
      <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-emerald-700">📈 Margen Potencial en Stock</p>
      <p class="mobile-total-value text-xl sm:text-2xl font-bold text-emerald-600 mt-1">${formatCOP(totalRetailValuation - totalCostValuation)}</p>
      <p class="mobile-total-sub text-[11px] text-gray-500 mt-1">Diferencia entre valor de venta y costo de inventario</p>
    </div>`;
}

function renderAdminInventory() {
  const tbody = document.getElementById("admin-inventory-body");
  if (!tbody) return;

  const q = normalizeText(document.getElementById("admin-inv-search")?.value || "");
  const list = allProducts.filter((p) => {
    if (isHiddenOrArchivedItem(p)) return false;
    const matchQ = !q || normalizeText(p.nombre || "").includes(q);
    if (!matchQ) return false;
    if (adminStockFilter === "out") return Number(p.stock_actual || 0) <= 0;
    if (adminStockFilter === "noimg") return !p.imagen_url;
    return true;
  });

  const categoryOptionsHtml = (selectedCatId) =>
    allCategories
      .map(
        (c) =>
          `<option value="${c.id_categoria}" ${Number(c.id_categoria) === Number(selectedCatId) ? "selected" : ""}>${escapeHtml(c.nombre)}</option>`
      )
      .join("");

  tbody.innerHTML = list.map((p) => {
    const stockNum = Number(p.stock_actual || 0);
    const isOut = stockNum <= 0;
    const isKit = isKitProduct(p);
    const catVisible = isVerEnCatalogoEnabled(p);
    const imgHtml = p.imagen_url
      ? `<img src="${escapeHtml(p.imagen_url)}" class="w-12 h-12 rounded-xl object-cover border border-pink-100" />`
      : `<div class="w-12 h-12 rounded-xl bg-soul-pastel text-soul-strawberry flex items-center justify-center text-[10px] font-bold">Sin foto</div>`;

    const costInputHtml = isKit
      ? `<input type="number" id="cost-${p.id_producto}" value="${Number(p.costo_produccion || 0)}" readonly disabled title="Costo calculado automáticamente por componentes del set"
           class="w-24 px-2 py-1 rounded-lg border border-pink-200 bg-gray-100 text-gray-600 text-xs font-semibold cursor-not-allowed" />`
      : `<input type="number" id="cost-${p.id_producto}" value="${Number(p.costo_produccion || 0)}"
           onchange="saveProductRow(${p.id_producto})" class="w-24 px-2 py-1 rounded-lg border border-pink-200 text-xs" />`;

    return `
      <tr class="${isOut ? "bg-amber-50/50" : ""}">
        <td class="p-3">${imgHtml}</td>
        <td class="p-3">
          <p class="font-semibold text-soul-dark">${escapeHtml(p.nombre)}</p>
          <p class="text-[11px] text-gray-400">ID #${p.id_producto}${isKit ? "" : ""}</p>
        </td>
        <td class="p-3">
          <select id="cat-${p.id_producto}" onchange="saveProductRow(${p.id_producto})" class="px-2.5 py-1 rounded-lg border border-pink-200 bg-white text-xs font-medium">
            ${categoryOptionsHtml(p.id_categoria)}
          </select>
        </td>
        <td class="p-3">
          <input type="number" id="stock-${p.id_producto}" value="${stockNum}" min="0"
            onchange="saveProductRow(${p.id_producto})" class="w-20 px-2 py-1 rounded-lg border border-pink-200 text-xs font-bold ${isOut ? "text-amber-700" : ""}" />
        </td>
        <td class="p-3">${costInputHtml}</td>
        <td class="p-3">
          <input type="number" id="price-${p.id_producto}" value="${Number(p.precio_venta || 0)}"
            onchange="saveProductRow(${p.id_producto})" class="w-24 px-2 py-1 rounded-lg border border-pink-200 text-xs font-semibold" />
        </td>
        <td class="p-3 text-center">
          <input type="checkbox" id="ver-cat-${p.id_producto}" ${catVisible ? "checked" : ""}
            onchange="toggleProductCatalogVisibility(${p.id_producto}, this.checked)"
            title="Mostrar u ocultar este producto en el catálogo público"
            class="w-4 h-4 accent-[#183624] cursor-pointer" />
        </td>
        <td class="p-3 text-right whitespace-nowrap space-x-1.5">
          <label class="cursor-pointer inline-block px-2.5 py-1.5 rounded-lg bg-soul-pastel text-soul-strawberry text-xs font-semibold hover:bg-pink-100">
            📷 Foto
            <input type="file" accept="image/*" class="hidden" onchange="uploadProductImage(event, ${p.id_producto})" />
          </label>
          <button onclick="archiveProductRow(${p.id_producto})" title="Archivar producto"
            class="px-2.5 py-1.5 rounded-lg bg-red-50 text-red-700 text-xs font-semibold hover:bg-red-100">
            Archivar
          </button>
        </td>
      </tr>`;
  }).join("");
}

async function toggleProductCatalogVisibility(idProducto, isVisible) {
  if (!sb) return;
  const checkbox = document.getElementById(`ver-cat-${idProducto}`);
  if (checkbox) checkbox.disabled = true;

  try {
    const { error } = await sb
      .from("productos")
      .update({ ver_en_catalogo: Boolean(isVisible) })
      .eq("id_producto", idProducto);

    if (error) {
      alert("Error actualizando visibilidad en catálogo: " + error.message);
      if (checkbox) checkbox.checked = !isVisible;
      return;
    }

    const target = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
    if (target) target.ver_en_catalogo = Boolean(isVisible);

    renderBrandFilterOptions();
    renderStoreCatalog();
    renderAdminCategoriesSection();
    showCartToast(isVisible ? "Visible en catálogo" : "Oculto del catálogo");
  } finally {
    if (checkbox) checkbox.disabled = false;
  }
}

async function archiveProductRow(idProducto) {
  if (!sb) return;
  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  const prodName = prod?.nombre || `ID #${idProducto}`;

  if (!confirm(`⚠️ Confirmación obligatoria:\n\n¿Seguro que deseas archivar "${prodName}"?\nEl producto se ocultará del catálogo público y del inventario activo.`)) {
    return;
  }

  let { error } = await sb
    .from("productos")
    .update({ archivado: true, ver_en_catalogo: false })
    .eq("id_producto", idProducto);

  if (error) {
    const fallbackRes = await sb
      .from("productos")
      .update({ ver_en_catalogo: false })
      .eq("id_producto", idProducto);
    error = fallbackRes.error;
  }

  if (error) {
    alert("No se pudo archivar el producto: " + error.message);
    return;
  }

  await refreshAllAdminData();
  alert(`Producto "${prodName}" archivado correctamente.`);
}

async function saveProductRow(idProducto) {
  if (!sb) return;
  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  const isKit = isKitProduct(prod);
  const stock = Number(document.getElementById(`stock-${idProducto}`)?.value || 0);
  const price = Number(document.getElementById(`price-${idProducto}`)?.value || 0);
  const catVal = Number(document.getElementById(`cat-${idProducto}`)?.value || prod?.id_categoria || 1);
  const verCatalogo = Boolean(document.getElementById(`ver-cat-${idProducto}`)?.checked);

  const payload = {
    stock_actual: stock,
    precio_venta: price,
    id_categoria: catVal,
    ver_en_catalogo: verCatalogo
  };

  if (!isKit) {
    payload.costo_produccion = Number(document.getElementById(`cost-${idProducto}`)?.value || 0);
  }

  const { error } = await sb.from("productos").update(payload).eq("id_producto", idProducto);

  if (error) {
    alert("Error guardando cambios: " + error.message);
    return;
  }
  await refreshAllAdminData();
  alert("Producto actualizado correctamente.");
}

function openNewProductModal() {
  const modal = document.getElementById("new-product-modal");
  if (!modal) return;

  const nameEl = document.getElementById("new-prod-name");
  const catEl = document.getElementById("new-prod-category");
  const stockEl = document.getElementById("new-prod-stock");
  const costEl = document.getElementById("new-prod-cost");
  const priceEl = document.getElementById("new-prod-price");
  const verCatEl = document.getElementById("new-prod-ver-catalogo");
  const imgEl = document.getElementById("new-prod-image");

  if (nameEl) nameEl.value = "";
  if (catEl) {
    catEl.innerHTML = allCategories.length > 0
      ? allCategories.map((c) => `<option value="${c.id_categoria}">${escapeHtml(c.nombre)}</option>`).join("")
      : `<option value="1">Impresión 3D &amp; Piezas</option><option value="2">Producción por Lotes / B2B</option>`;
    catEl.value = allCategories.length > 0 ? String(allCategories[0].id_categoria) : "1";
  }
  if (stockEl) stockEl.value = "1";
  if (costEl) costEl.value = "0";
  if (priceEl) priceEl.value = "0";
  if (verCatEl) verCatEl.checked = true;
  if (imgEl) imgEl.value = "";

  newProductInsumos = [];
  newProductCostManuallyEdited = false;
  clearNewProdInsumoSelection();
  renderNewProductInsumosList();

  modal.classList.remove("hidden");
  modal.scrollTop = 0;
  syncBodyModalScrollLock();
}

function closeNewProductModal() {
  document.getElementById("new-product-insumo-suggestions")?.classList.add("hidden");
  document.getElementById("new-product-modal")?.classList.add("hidden");
  syncBodyModalScrollLock();
}

function getInsumoUnitCost(insumo) {
  if (!insumo) return 0;
  const qty = Number(insumo.cantidad_comprada || 0);
  const cost = Number(insumo.costo_compra || 0);
  if (qty > 0 && cost >= 0) {
    return cost / qty;
  }
  return Number(insumo.costo_unitario || 0);
}

function getSelectedNewProdInsumo() {
  const hiddenId = Number(document.getElementById("new-prod-selected-insumo-id")?.value || 0);
  if (hiddenId > 0) {
    return allInsumosCache.find((i) => Number(i.id_insumo) === hiddenId) || null;
  }
  const typed = normalizeText(document.getElementById("new-prod-insumo-search")?.value || "");
  if (!typed) return null;
  return allInsumosCache.find((i) => normalizeText(i.nombre || "") === typed) || null;
}

function updateNewProdInsumoSelectionUI(insumo = null) {
  const hiddenIdEl = document.getElementById("new-prod-selected-insumo-id");
  const clearBtn = document.getElementById("new-prod-insumo-clear-btn");
  const qtyLabel = document.getElementById("new-prod-insumo-qty-label");
  const qtyInput = document.getElementById("new-prod-insumo-qty");
  const hintEl = document.getElementById("new-prod-selected-insumo-hint");

  if (insumo) {
    if (hiddenIdEl) hiddenIdEl.value = String(insumo.id_insumo);
    if (clearBtn) clearBtn.classList.remove("hidden");
    const unit = insumo.unidad_medida || "unidad";
    const unitCost = getInsumoUnitCost(insumo);
    if (qtyLabel) qtyLabel.textContent = `Cantidad en ${unit} *`;
    if (qtyInput) qtyInput.placeholder = `Ej. 45 ${unit}`;
    if (hintEl) {
      hintEl.innerHTML =
        `<span class="font-bold text-soul-strawberry">${escapeHtml(insumo.nombre)}</span> · ` +
        `Unidad de medida: <strong>${escapeHtml(unit)}</strong> · ` +
        `Costo unitario: <strong class="text-emerald-700">${formatCOP(unitCost)}</strong> por ${escapeHtml(unit)}`;
      hintEl.className = "text-xs text-emerald-900 bg-emerald-50 px-3.5 py-2 rounded-xl border border-emerald-200";
    }
  } else {
    if (hiddenIdEl) hiddenIdEl.value = "";
    const hasText = Boolean((document.getElementById("new-prod-insumo-search")?.value || "").trim());
    if (clearBtn) clearBtn.classList.toggle("hidden", !hasText);
    if (qtyLabel) qtyLabel.textContent = "Cantidad (unidad de medida)";
    if (qtyInput) qtyInput.placeholder = "Ej. 45";
    if (hintEl) {
      hintEl.textContent = "Escribe arriba para buscar un insumo y ver su unidad de medida y costo unitario.";
      hintEl.className = "text-xs text-gray-500 bg-white/80 px-3.5 py-2 rounded-xl border border-pink-100";
    }
  }
}

function clearNewProdInsumoSelection() {
  const searchInput = document.getElementById("new-prod-insumo-search");
  const qtyInput = document.getElementById("new-prod-insumo-qty");
  const box = document.getElementById("new-prod-insumo-suggestions");
  if (searchInput) searchInput.value = "";
  if (qtyInput) qtyInput.value = "";
  if (box) box.classList.add("hidden");
  updateNewProdInsumoSelectionUI(null);
  searchInput?.focus();
}

function handleNewProdInsumoSearchInput() {
  const input = document.getElementById("new-prod-insumo-search");
  const box = document.getElementById("new-prod-insumo-suggestions");
  if (!input || !box) return;

  const rawText = input.value || "";
  const query = normalizeText(rawText);
  const clearBtn = document.getElementById("new-prod-insumo-clear-btn");
  if (clearBtn) clearBtn.classList.toggle("hidden", !rawText.trim());

  const exactMatch = allInsumosCache.find((i) => normalizeText(i.nombre || "") === query);
  updateNewProdInsumoSelectionUI(exactMatch || null);

  if (!allInsumosCache.length) {
    box.innerHTML = `<div class="p-3.5 text-xs text-gray-500 text-center">No hay insumos registrados aún. Créalos primero en la pestaña <strong>Insumos</strong>.</div>`;
    box.classList.remove("hidden");
    return;
  }

  const terms = query.split(/\s+/).filter(Boolean);
  const matches = terms.length
    ? allInsumosCache.filter((ins) => {
        const hay = normalizeText(`${ins.nombre || ""} ${ins.unidad_medida || ""}`);
        return terms.every((t) => hay.includes(t));
      })
    : allInsumosCache.slice(0, 12);

  if (!matches.length) {
    box.innerHTML = `<div class="p-3.5 text-xs text-gray-500 text-center">No se encontraron insumos que coincidan con "${escapeHtml(rawText)}".</div>`;
    box.classList.remove("hidden");
    return;
  }

  box.innerHTML = matches.slice(0, 15).map((ins, idx) => {
    const unit = ins.unidad_medida || "unidad";
    const unitCost = getInsumoUnitCost(ins);
    return `
      <button type="button" class="autocomplete-item ${idx === 0 ? "active" : ""}" onclick="selectNewProdInsumo(${ins.id_insumo})">
        <div class="min-w-0 flex-1">
          <p class="text-sm font-bold text-soul-dark truncate">${escapeHtml(ins.nombre)}</p>
          <p class="text-xs text-gray-500 mt-0.5">Unidad: <strong class="text-soul-strawberry">${escapeHtml(unit)}</strong></p>
        </div>
        <span class="px-2.5 py-1 rounded-full text-xs font-bold bg-soul-pastel text-soul-strawberry whitespace-nowrap shrink-0">
          ${formatCOP(unitCost)} / ${escapeHtml(unit)}
        </span>
      </button>`;
  }).join("");

  box.classList.remove("hidden");
}

function selectNewProdInsumo(idInsumo) {
  const ins = allInsumosCache.find((i) => Number(i.id_insumo) === Number(idInsumo));
  if (!ins) return;

  const input = document.getElementById("new-prod-insumo-search");
  const box = document.getElementById("new-prod-insumo-suggestions");
  if (input) input.value = ins.nombre;
  if (box) box.classList.add("hidden");

  updateNewProdInsumoSelectionUI(ins);
  document.getElementById("new-prod-insumo-qty")?.focus();
}

function addInsumoToNewProductForm() {
  const qty = Number(document.getElementById("new-prod-insumo-qty")?.value || 0);
  const insumo = getSelectedNewProdInsumo();

  if (!insumo) {
    alert("Busca y selecciona un insumo válido de la lista.");
    document.getElementById("new-prod-insumo-search")?.focus();
    return;
  }
  if (!Number.isFinite(qty) || qty <= 0) {
    alert(`Ingresa una cantidad válida mayor a 0 en ${insumo.unidad_medida || "su unidad de medida"}.`);
    document.getElementById("new-prod-insumo-qty")?.focus();
    return;
  }

  const existing = newProductInsumos.find((x) => Number(x.id_insumo) === Number(insumo.id_insumo));
  if (existing) {
    existing.cantidad_usada = Number(existing.cantidad_usada) + qty;
  } else {
    newProductInsumos.push({
      id_insumo: Number(insumo.id_insumo),
      nombre: insumo.nombre,
      unidad_medida: insumo.unidad_medida || "unidad",
      costo_unitario: getInsumoUnitCost(insumo),
      cantidad_usada: qty
    });
  }

  const searchInput = document.getElementById("new-prod-insumo-search");
  const qtyInput = document.getElementById("new-prod-insumo-qty");
  if (searchInput) searchInput.value = "";
  if (qtyInput) qtyInput.value = "";
  updateNewProdInsumoSelectionUI(null);
  renderNewProductInsumosList();
}

function updateNewProductInsumoQty(index, newQtyVal) {
  const item = newProductInsumos[index];
  if (!item) return;
  const q = Number(newQtyVal);
  if (!Number.isFinite(q) || q <= 0) return;
  item.cantidad_usada = q;
  renderNewProductInsumosList();
}

function removeNewProductInsumo(index) {
  newProductInsumos.splice(index, 1);
  renderNewProductInsumosList();
}

function getNewProductInsumosTotalCost() {
  return newProductInsumos.reduce((sum, item) => {
    const unitCost = Number(item.costo_unitario || 0);
    const qty = Number(item.cantidad_usada || 0);
    return sum + unitCost * qty;
  }, 0);
}

function markNewProdCostManuallyEdited() {
  newProductCostManuallyEdited = true;
}

function applyInsumosCostToNewProduct() {
  const totalCost = Math.round(getNewProductInsumosTotalCost());
  const costInput = document.getElementById("new-prod-cost");
  if (costInput) costInput.value = String(totalCost);
  newProductCostManuallyEdited = false;
}

function renderNewProductInsumosList() {
  const listEl = document.getElementById("new-prod-insumos-list");
  const badgeEl = document.getElementById("new-prod-insumos-cost-badge");
  const totalCost = getNewProductInsumosTotalCost();

  if (badgeEl) {
    badgeEl.textContent = `Costo insumos: ${formatCOP(Math.round(totalCost))}`;
  }

  const costInput = document.getElementById("new-prod-cost");
  if (costInput && !newProductCostManuallyEdited) {
    costInput.value = String(Math.round(totalCost));
  }

  if (!listEl) return;

  if (!newProductInsumos.length) {
    listEl.innerHTML = `<p class="text-xs text-gray-400 italic">Aún no has agregado insumos a este producto.</p>`;
    return;
  }

  listEl.innerHTML = newProductInsumos.map((item, idx) => {
    const subtotal = Number(item.costo_unitario || 0) * Number(item.cantidad_usada || 0);
    return `
      <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 p-3 rounded-xl bg-white border border-pink-100 text-xs sm:text-sm">
        <div class="min-w-0 flex-1">
          <p class="font-bold text-soul-dark truncate">${escapeHtml(item.nombre)}</p>
          <p class="text-xs text-gray-500 mt-0.5">
            ${formatCOP(item.costo_unitario)} / ${escapeHtml(item.unidad_medida)} ·
            Subtotal: <strong class="text-soul-strawberry">${formatCOP(Math.round(subtotal))}</strong>
          </p>
        </div>
        <div class="flex items-center justify-between sm:justify-end gap-2 shrink-0">
          <div class="flex items-center gap-1.5">
            <input type="number" inputmode="decimal" min="0.0001" step="any" value="${item.cantidad_usada}"
              onchange="updateNewProductInsumoQty(${idx}, this.value)"
              class="w-24 px-2.5 py-1.5 rounded-lg border border-pink-200 text-center text-xs sm:text-sm font-bold" />
            <span class="text-xs font-semibold text-gray-600">${escapeHtml(item.unidad_medida)}</span>
          </div>
          <button type="button" onclick="removeNewProductInsumo(${idx})"
            class="px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold">
            ✕
          </button>
        </div>
      </div>`;
  }).join("");
}

async function submitNewProduct(event) {
  event.preventDefault();
  if (!sb) return;

  const name = (document.getElementById("new-prod-name")?.value || "").trim();
  const idCategoria = Number(document.getElementById("new-prod-category")?.value || 1);
  const stockActual = Math.max(0, Math.floor(Number(document.getElementById("new-prod-stock")?.value || 0)));
  const costoProduccion = Math.max(0, Number(document.getElementById("new-prod-cost")?.value || 0));
  const precioVenta = Math.max(0, Number(document.getElementById("new-prod-price")?.value || 0));
  const verEnCatalogo = Boolean(document.getElementById("new-prod-ver-catalogo")?.checked);
  const imageFile = document.getElementById("new-prod-image")?.files?.[0] || null;

  if (!name) {
    alert("Escribe el nombre del producto o servicio.");
    return;
  }

  const btn = document.getElementById("btn-submit-new-product");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Guardando...";
  }

  try {
    const insertPayload = {
      nombre: name,
      id_categoria: idCategoria,
      stock_actual: stockActual,
      costo_produccion: costoProduccion,
      precio_venta: precioVenta,
      ver_en_catalogo: verEnCatalogo
    };

    let { data: createdProd, error: insErr } = await sb
      .from("productos")
      .insert(insertPayload)
      .select()
      .single();

    if (insErr && String(insErr.message || "").toLowerCase().includes("ver_en_catalogo")) {
      const fallbackPayload = { ...insertPayload };
      delete fallbackPayload.ver_en_catalogo;
      const retry = await sb.from("productos").insert(fallbackPayload).select().single();
      createdProd = retry.data;
      insErr = retry.error;
    }

    if (insErr || !createdProd) {
      alert("Error creando producto: " + (insErr?.message || "No se pudo guardar el producto"));
      return;
    }

    const newProdId = Number(createdProd.id_producto);

    if (newProductInsumos.length > 0) {
      const recetaRows = newProductInsumos.map((item) => ({
        id_producto: newProdId,
        id_insumo: Number(item.id_insumo),
        cantidad_usada: Number(item.cantidad_usada)
      }));

      const { error: recErr } = await sb.from("recetas").insert(recetaRows);
      if (recErr) {
        console.warn("Producto creado, pero hubo un error guardando insumos en recetas:", recErr);
      }
    }

    if (imageFile) {
      try {
        const optimized = await compressImageToWebP(imageFile, {
          maxDimension: 1000,
          targetMaxBytes: 180 * 1024
        });
        const fileName = `prod_${newProdId}_${Date.now()}.${optimized.ext}`;
        const { error: upErr } = await sb.storage
          .from(STORAGE_BUCKET)
          .upload(fileName, optimized.blob, {
            upsert: true,
            contentType: optimized.mimeType
          });

        if (!upErr) {
          const { data: pub } = sb.storage.from(STORAGE_BUCKET).getPublicUrl(fileName);
          await sb
            .from("productos")
            .update({ imagen_url: pub.publicUrl })
            .eq("id_producto", newProdId);
        }
      } catch (imgErr) {
        console.warn("Producto creado, pero falló la subida de imagen:", imgErr);
      }
    }

    closeNewProductModal();
    await refreshAllAdminData();
    alert(`✅ Producto "${name}" agregado al inventario correctamente.`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Guardar en Inventario";
    }
  }
}

function updateNewInsumoUnitCostPreview() {
  const qty = Number(document.getElementById("new-insumo-qty")?.value || 0);
  const cost = Number(document.getElementById("new-insumo-cost")?.value || 0);
  const unit = (document.getElementById("new-insumo-unit")?.value || "").trim() || "unidad";
  const previewEl = document.getElementById("new-insumo-unit-preview");
  if (!previewEl) return;

  if (qty > 0 && cost >= 0) {
    const unitCost = cost / qty;
    previewEl.innerHTML = `Costo calculado por unidad de medida: <strong class="text-soul-strawberry">${formatCOP(unitCost)}</strong> por <strong>${escapeHtml(unit)}</strong>`;
  } else {
    previewEl.innerHTML = `Costo calculado por unidad de medida: <strong class="text-soul-strawberry">$0</strong>`;
  }
}

function renderAdminInsumos() {
  const kpiWrap = document.getElementById("admin-insumos-kpis");
  const tbody = document.getElementById("admin-insumos-body");
  if (!tbody) return;

  const totalPurchaseValue = allInsumosCache.reduce((sum, ins) => {
    const cost = Number(ins.costo_compra ?? (Number(ins.costo_unitario || 0) * Number(ins.cantidad_comprada || 0)));
    return sum + Math.max(0, cost);
  }, 0);

  const avgUnitCost = allInsumosCache.length > 0
    ? allInsumosCache.reduce((sum, ins) => sum + getInsumoUnitCost(ins), 0) / allInsumosCache.length
    : 0;

  if (kpiWrap) {
    kpiWrap.innerHTML = `
      <div class="mobile-total-card bg-white rounded-2xl p-4 border border-pink-100 shadow-sm">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-soul-strawberry">🧪 Insumos Registrados</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-soul-dark mt-1">${allInsumosCache.length}</p>
        <p class="mobile-total-sub text-[11px] text-gray-500 mt-1">Filamentos, resinas, empaques y piezas base</p>
      </div>
      <div class="mobile-total-card bg-white rounded-2xl p-4 border border-amber-200 shadow-sm">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-amber-700">💰 Inversión Total en Insumos</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-amber-800 mt-1">${formatCOP(totalPurchaseValue)}</p>
        <p class="mobile-total-sub text-[11px] text-gray-500 mt-1">Suma de costos de compra registrados</p>
      </div>
      <div class="mobile-total-card bg-white rounded-2xl p-4 border border-emerald-200 shadow-sm">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-emerald-700">📐 Costo Unitario Promedio</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-emerald-600 mt-1">${formatCOP(avgUnitCost)}</p>
        <p class="mobile-total-sub text-[11px] text-gray-500 mt-1">Calculado según unidad de medida</p>
      </div>`;
  }

  const q = normalizeText(document.getElementById("admin-insumos-search")?.value || "");
  const filtered = allInsumosCache.filter((ins) => {
    if (!q) return true;
    const hay = normalizeText(`${ins.nombre || ""} ${ins.unidad_medida || ""}`);
    return hay.includes(q);
  });

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-gray-400 text-sm">No hay insumos registrados que coincidan con el filtro.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((ins) => {
    const id = Number(ins.id_insumo);
    const qtyPurchased = Number(ins.cantidad_comprada ?? 1);
    const purchaseCost = Number(ins.costo_compra ?? (Number(ins.costo_unitario || 0) * qtyPurchased));
    const unitCost = getInsumoUnitCost({ ...ins, cantidad_comprada: qtyPurchased, costo_compra: purchaseCost });
    const currentStock = Number(ins.stock_actual ?? qtyPurchased);
    const unit = ins.unidad_medida || "unidad";

    return `
      <tr>
        <td class="p-3">
          <input type="text" id="ins-name-${id}" onchange="saveInsumoRow(${id})" value="${escapeHtml(ins.nombre || "")}"
            class="w-48 px-2.5 py-1.5 rounded-lg border border-pink-200 text-xs sm:text-sm font-semibold text-soul-dark" />
        </td>
        <td class="p-3">
          <input type="text" id="ins-unit-${id}" onchange="saveInsumoRow(${id})" value="${escapeHtml(unit)}"
            class="w-28 px-2.5 py-1.5 rounded-lg border border-pink-200 text-xs sm:text-sm" />
        </td>
        <td class="p-3 text-right">
          <input type="number" id="ins-qty-${id}" inputmode="decimal" min="0.0001" step="any" value="${qtyPurchased}"
            oninput="recalcInsumoRowUnitCost(${id})" onchange="saveInsumoRow(${id})"
            class="w-24 px-2.5 py-1.5 rounded-lg border border-pink-200 text-right text-xs sm:text-sm font-semibold" />
        </td>
        <td class="p-3 text-right">
          <input type="number" id="ins-cost-${id}" inputmode="decimal" min="0" step="any" value="${purchaseCost}"
            oninput="recalcInsumoRowUnitCost(${id})" onchange="saveInsumoRow(${id})"
            class="w-28 px-2.5 py-1.5 rounded-lg border border-pink-200 text-right text-xs sm:text-sm font-semibold" />
        </td>
        <td id="ins-unitcost-${id}" class="p-3 text-right font-bold text-emerald-700 whitespace-nowrap">
          ${formatCOP(unitCost)} / ${escapeHtml(unit)}
        </td>
        <td class="p-3 text-right font-semibold text-gray-700 whitespace-nowrap">
          ${currentStock} ${escapeHtml(unit)}
        </td>
        <td class="p-3 text-right whitespace-nowrap space-x-1.5">
          <button type="button" onclick="deleteInsumoRow(${id})"
            class="px-2.5 py-1.5 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-semibold">
            Eliminar
          </button>
        </td>
      </tr>`;
  }).join("");
}

function recalcInsumoRowUnitCost(idInsumo) {
  const qty = Number(document.getElementById(`ins-qty-${idInsumo}`)?.value || 0);
  const cost = Number(document.getElementById(`ins-cost-${idInsumo}`)?.value || 0);
  const unit = (document.getElementById(`ins-unit-${idInsumo}`)?.value || "").trim() || "unidad";
  const cell = document.getElementById(`ins-unitcost-${idInsumo}`);
  if (!cell) return;
  const unitCost = qty > 0 && cost >= 0 ? cost / qty : 0;
  cell.textContent = `${formatCOP(unitCost)} / ${unit}`;
}

async function submitNewInsumo(event) {
  event.preventDefault();
  if (!sb) return;

  const name = (document.getElementById("new-insumo-name")?.value || "").trim();
  const unit = (document.getElementById("new-insumo-unit")?.value || "").trim();
  const qty = Number(document.getElementById("new-insumo-qty")?.value || 0);
  const cost = Number(document.getElementById("new-insumo-cost")?.value || 0);

  if (!name || !unit || qty <= 0 || cost < 0) {
    alert("Completa nombre, unidad de medida, cantidad comprada (> 0) y costo total.");
    return;
  }

  const unitCost = cost / qty;
  const btn = document.getElementById("btn-submit-new-insumo");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Guardando...";
  }

  try {
    const payload = {
      nombre: name,
      unidad_medida: unit,
      cantidad_comprada: qty,
      costo_compra: cost,
      costo_unitario: unitCost,
      stock_actual: qty
    };

    const { error } = await sb.from("insumos").insert(payload);
    if (error) {
      alert("Error creando insumo: " + error.message);
      return;
    }

    document.getElementById("new-insumo-name").value = "";
    document.getElementById("new-insumo-unit").value = "";
    document.getElementById("new-insumo-qty").value = "";
    document.getElementById("new-insumo-cost").value = "";
    updateNewInsumoUnitCostPreview();

    await refreshAllAdminData();
    alert(`✅ Insumo "${name}" guardado (${formatCOP(unitCost)} por ${unit}).`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "+ Guardar Insumo";
    }
  }
}

async function saveInsumoRow(idInsumo) {
  if (!sb) return;
  const name = (document.getElementById(`ins-name-${idInsumo}`)?.value || "").trim();
  const unit = (document.getElementById(`ins-unit-${idInsumo}`)?.value || "").trim();
  const qty = Number(document.getElementById(`ins-qty-${idInsumo}`)?.value || 0);
  const cost = Number(document.getElementById(`ins-cost-${idInsumo}`)?.value || 0);

  if (!name || !unit || qty <= 0 || cost < 0) {
    alert("Verifica que el nombre, unidad, cantidad (> 0) y costo sean válidos.");
    return;
  }

  const unitCost = cost / qty;
  const { error } = await sb
    .from("insumos")
    .update({
      nombre: name,
      unidad_medida: unit,
      cantidad_comprada: qty,
      costo_compra: cost,
      costo_unitario: unitCost
    })
    .eq("id_insumo", idInsumo);

  if (error) {
    alert("Error actualizando insumo: " + error.message);
    return;
  }

  await refreshAllAdminData();
  alert(`Insumo "${name}" actualizado correctamente.`);
}

async function deleteInsumoRow(idInsumo) {
  if (!sb) return;
  const ins = allInsumosCache.find((i) => Number(i.id_insumo) === Number(idInsumo));
  const label = ins?.nombre || `ID #${idInsumo}`;

  if (!confirm(`⚠️ Confirmación obligatoria:\n\n¿Seguro que deseas eliminar el insumo "${label}"?`)) {
    return;
  }

  await sb.from("recetas").delete().eq("id_insumo", idInsumo);
  const { error } = await sb.from("insumos").delete().eq("id_insumo", idInsumo);

  if (error) {
    alert("Error eliminando insumo: " + error.message);
    return;
  }

  await refreshAllAdminData();
  alert(`Insumo "${label}" eliminado.`);
}

function formatKB(bytes) {
  return `${Math.max(1, Math.round(Number(bytes || 0) / 1024))} KB`;
}

async function loadImageElement(src, { useCors = false } = {}) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (useCors) img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err || new Error("No se pudo cargar la imagen"));
    img.src = src;
  });
}

function canvasToBlobAsync(canvas, mimeType, quality) {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Error generando blob de imagen"))),
      mimeType,
      quality
    );
  });
}

async function compressImageToWebP(sourceFileOrUrl, options = {}) {
  const maxDimension = options.maxDimension || 1000;
  const targetMaxBytes = options.targetMaxBytes || 180 * 1024;
  const isUrl = typeof sourceFileOrUrl === "string";

  let img;
  let objectUrl = null;
  if (isUrl) {
    const sep = sourceFileOrUrl.includes("?") ? "&" : "?";
    img = await loadImageElement(`${sourceFileOrUrl}${sep}t=${Date.now()}`, { useCors: true });
  } else {
    objectUrl = URL.createObjectURL(sourceFileOrUrl);
    try {
      img = await loadImageElement(objectUrl, { useCors: false });
    } finally {
      URL.revokeObjectURL(objectUrl);
    }
  }

  let width = img.naturalWidth || img.width;
  let height = img.naturalHeight || img.height;
  if (!width || !height) {
    throw new Error("Dimensiones de imagen inválidas");
  }

  if (width > maxDimension || height > maxDimension) {
    if (width >= height) {
      height = Math.round((height * maxDimension) / width);
      width = maxDimension;
    } else {
      width = Math.round((width * maxDimension) / height);
      height = maxDimension;
    }
  }

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  ctx.drawImage(img, 0, 0, width, height);

  const qualities = [0.82, 0.72, 0.62, 0.52];
  let bestBlob = null;
  let mimeType = "image/webp";
  let ext = "webp";

  for (const q of qualities) {
    const blob = await canvasToBlobAsync(canvas, "image/webp", q);
    bestBlob = blob;
    if (blob.size <= targetMaxBytes) break;
  }

  if (!bestBlob || bestBlob.type !== "image/webp") {
    mimeType = "image/jpeg";
    ext = "jpg";
    for (const q of qualities) {
      const blob = await canvasToBlobAsync(canvas, "image/jpeg", q);
      bestBlob = blob;
      if (blob.size <= targetMaxBytes) break;
    }
  }

  return { blob: bestBlob, mimeType, ext };
}

async function uploadProductImage(event, idProducto) {
  if (!sb) return;
  const file = event.target.files?.[0];
  if (!file) return;

  const inputEl = event.target;
  const originalSize = file.size;

  try {
    const optimized = await compressImageToWebP(file, {
      maxDimension: 1000,
      targetMaxBytes: 180 * 1024
    });

    const fileName = `prod_${idProducto}_${Date.now()}.${optimized.ext}`;
    const { error: upErr } = await sb.storage
      .from(STORAGE_BUCKET)
      .upload(fileName, optimized.blob, {
        upsert: true,
        contentType: optimized.mimeType
      });

    if (upErr) {
      alert("Error subiendo imagen: " + upErr.message);
      return;
    }

    const { data: pub } = sb.storage.from(STORAGE_BUCKET).getPublicUrl(fileName);
    const { error: dbErr } = await sb
      .from("productos")
      .update({ imagen_url: pub.publicUrl })
      .eq("id_producto", idProducto);

    if (dbErr) {
      alert("Error guardando URL de imagen: " + dbErr.message);
      return;
    }

    await refreshAllAdminData();
    alert(
      `Imagen optimizada y subida (${formatKB(originalSize)} → ${formatKB(optimized.blob.size)} en ${optimized.ext.toUpperCase()}).`
    );
  } catch (err) {
    alert("No se pudo comprimir o subir la imagen: " + (err?.message || err));
  } finally {
    if (inputEl) inputEl.value = "";
  }
}

async function optimizeAllExistingImages() {
  if (!sb) return;
  const btn = document.getElementById("btn-optimize-existing-images");
  const candidates = allProducts.filter((p) => !isHiddenOrArchivedItem(p) && Boolean(p.imagen_url));

  if (candidates.length === 0) {
    alert("No hay productos con imágenes para optimizar.");
    return;
  }

  if (!confirm(`Se revisarán y reoptimizarán ${candidates.length} imágenes de productos a formato WebP ligero (<180 KB aprox.). ¿Deseas continuar?`)) {
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = "⏳ Optimizando...";
  }

  let processed = 0;
  let skipped = 0;
  let savedBytes = 0;

  try {
    for (const p of candidates) {
      try {
        const headResp = await fetch(p.imagen_url, { method: "HEAD" });
        const contentLength = Number(headResp.headers.get("content-length") || 0);
        const alreadyWebpSmall =
          String(p.imagen_url).toLowerCase().endsWith(".webp") &&
          contentLength > 0 &&
          contentLength <= 190 * 1024;

        if (alreadyWebpSmall) {
          skipped++;
          continue;
        }

        const optimized = await compressImageToWebP(p.imagen_url, {
          maxDimension: 1000,
          targetMaxBytes: 180 * 1024
        });

        const fileName = `prod_${p.id_producto}_opt_${Date.now()}.${optimized.ext}`;
        const { error: upErr } = await sb.storage
          .from(STORAGE_BUCKET)
          .upload(fileName, optimized.blob, {
            upsert: true,
            contentType: optimized.mimeType
          });

        if (upErr) {
          skipped++;
          continue;
        }

        const { data: pub } = sb.storage.from(STORAGE_BUCKET).getPublicUrl(fileName);
        const { error: dbErr } = await sb
          .from("productos")
          .update({ imagen_url: pub.publicUrl })
          .eq("id_producto", p.id_producto);

        if (dbErr) {
          skipped++;
          continue;
        }

        processed++;
        if (contentLength > optimized.blob.size) {
          savedBytes += contentLength - optimized.blob.size;
        }
      } catch (_itemErr) {
        skipped++;
      }
    }

    await refreshAllAdminData();
    alert(
      `Optimización completada:\n• Imágenes optimizadas: ${processed}\n• Omitidas/sin cambios: ${skipped}\n• Espacio ahorrado estimado: ${formatKB(savedBytes)}`
    );
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "⚡ Optimizar Fotos Pesadas";
    }
  }
}

function getPieceComponentCandidates() {
  return allProducts.filter(
    (p) => !isHiddenOrArchivedItem(p) && Number(p.id_categoria) !== KIT_CATEGORY_ID
  );
}

function computeKitProductionCost(componentsList) {
  return (componentsList || []).reduce((sum, comp) => {
    const qty = Math.max(1, Number(comp.cantidad_usada || 1));
    const unitCost = Number(comp.costo_unitario ?? comp.costo_produccion ?? 0);
    return sum + qty * unitCost;
  }, 0);
}

function syncKitModalCostAndMargin() {
  const totalCost = computeKitProductionCost(kitFormComponents);
  const priceInput = document.getElementById("kit-form-price");
  const lockedCostInput = document.getElementById("kit-form-cost-locked");
  const marginEl = document.getElementById("kit-margin-preview");

  if (lockedCostInput) {
    lockedCostInput.value = formatCOP(totalCost);
  }

  const salePrice = Math.max(0, Number(priceInput?.value || 0));
  const profit = salePrice - totalCost;
  if (marginEl) {
    const profitColor = profit >= 0 ? "text-emerald-700" : "text-red-600";
    marginEl.innerHTML =
      `Costo de producción calculado: <strong>${formatCOP(totalCost)}</strong> · ` +
      `Precio de venta: <strong>${formatCOP(salePrice)}</strong> · ` +
      `<span class="${profitColor}">Ganancia estimada: <strong>${formatCOP(profit)}</strong></span>`;
  }
}

async function loadKitsAndRecipes() {
  if (!sb) return;
  const grid = document.getElementById("admin-kits-grid");
  if (!grid) return;

  const { data: kits } = await sb
    .from("productos")
    .select("*")
    .eq("id_categoria", KIT_CATEGORY_ID)
    .order("nombre");

  const { data: recetas } = await sb.from("recetas").select("*");
  const pieces = getPieceComponentCandidates();

  const kitList = (kits || []).filter((k) => !isHiddenOrArchivedItem(k));

  if (kitList.length === 0) {
    grid.innerHTML = `
      <div class="col-span-full bg-white rounded-2xl p-8 border border-pink-100 text-center space-y-2">
        <p class="font-bold text-soul-dark">Aún no hay sets o ensambles registrados en Categoría 3</p>
        <p class="text-xs text-gray-500">Haz clic en <strong>+ Crear Nuevo Set / Ensamble</strong> para armar uno con las piezas del inventario.</p>
      </div>`;
    return;
  }

  grid.innerHTML = kitList.map((kit) => {
    const kitId = Number(kit.id_producto);
    const kitRecetas = (recetas || []).filter((r) => Number(r.id_producto) === kitId);

    const resolvedComponents = kitRecetas.map((r) => {
      const compId = r.id_producto_componente != null ? Number(r.id_producto_componente) : Number(r.id_insumo);
      const foundPiece = pieces.find((p) => Number(p.id_producto) === compId);
      const unitCost = foundPiece ? Number(foundPiece.costo_produccion || 0) : 0;
      const qty = Math.max(1, Number(r.cantidad_usada || 1));
      return {
        id_producto_componente: compId,
        nombre: foundPiece?.nombre || `Pieza #${compId}`,
        stock_actual: Number(foundPiece?.stock_actual || 0),
        costo_unitario: unitCost,
        cantidad_usada: qty,
        subtotal_costo: unitCost * qty
      };
    });

    const calculatedCost = resolvedComponents.length > 0
      ? computeKitProductionCost(resolvedComponents)
      : Number(kit.costo_produccion || 0);

    const salePrice = Number(kit.precio_venta || 0);
    const unitProfit = salePrice - calculatedCost;

    const componentsRowsHtml = resolvedComponents.length > 0
      ? resolvedComponents.map((c) => `
          <div class="flex items-center justify-between text-xs bg-soul-cream px-3 py-2 rounded-xl gap-2">
            <div class="min-w-0">
              <span class="font-semibold text-soul-dark">${escapeHtml(c.nombre)}</span>
              <span class="text-[11px] text-gray-400 ml-1.5">(Stock pieza: ${c.stock_actual} · ${formatCOP(c.costo_unitario)} c/u)</span>
            </div>
            <span class="font-bold text-soul-strawberry whitespace-nowrap">${c.cantidad_usada} ud(s) · ${formatCOP(c.subtotal_costo)}</span>
          </div>`).join("")
      : `<p class="text-xs text-gray-400 italic">Sin piezas asignadas aún. Edita este set para agregar componentes.</p>`;

    return `
      <div class="bg-white rounded-2xl p-5 border border-pink-100 shadow-sm space-y-4">
        <div class="flex items-start justify-between gap-3">
          <div>
            <span class="px-2.5 py-0.5 rounded-full text-[10px] font-bold uppercase bg-soul-pastel text-soul-strawberry">Categoría 3 · Set / Ensamble</span>
            <h4 class="font-bold text-lg text-soul-dark mt-1">${escapeHtml(kit.nombre)}</h4>
            <p class="text-xs text-gray-500 mt-0.5">
              Stock set: <strong>${Number(kit.stock_actual || 0)}</strong> ·
              🔒 Costo prod.: <strong class="text-soul-dark">${formatCOP(calculatedCost)}</strong> ·
              Venta: <strong class="text-soul-strawberry">${formatCOP(salePrice)}</strong> ·
              Ganancia: <strong class="${unitProfit >= 0 ? "text-emerald-700" : "text-red-600"}">${formatCOP(unitProfit)}</strong>
            </p>
          </div>
          <button type="button" onclick="openKitFormModal(${kitId})"
            class="px-3.5 py-1.5 rounded-xl bg-soul-pastel hover:bg-pink-100 text-soul-strawberry text-xs font-bold transition shrink-0">
            ✏️ Editar Set
          </button>
        </div>

        <div class="space-y-1.5 border-t border-pink-50 pt-3">
          <p class="text-[11px] font-bold uppercase text-gray-400">Piezas / Componentes incluidos</p>
          ${componentsRowsHtml}
        </div>
      </div>`;
  }).join("");
}

function setupKitComponentSearchListeners() {
  document.addEventListener("click", (e) => {
    const wrap = document.getElementById("kit-comp-search-wrapper");
    if (wrap && !wrap.contains(e.target)) {
      document.getElementById("kit-comp-suggestions")?.classList.add("hidden");
    }
  });
}

function handleKitComponentSearchInput() {
  const input = document.getElementById("kit-comp-search-input");
  const box = document.getElementById("kit-comp-suggestions");
  if (!input || !box) return;

  const query = normalizeText(input.value);
  const pieces = getPieceComponentCandidates();

  const matches = query
    ? pieces.filter((p) => normalizeText(p.nombre || "").includes(query))
    : pieces.slice(0, 12);

  if (matches.length === 0) {
    box.innerHTML = `<div class="p-3 text-xs text-gray-400 text-center">No se encontraron piezas que coincidan con "${escapeHtml(input.value)}".</div>`;
    box.classList.remove("hidden");
    return;
  }

  box.innerHTML = matches.slice(0, 15).map((p) => {
    const stock = Number(p.stock_actual || 0);
    const unitCost = Number(p.costo_produccion || 0);
    return `
      <button type="button" class="autocomplete-item" onclick="addComponentToKitForm(${p.id_producto})">
        <div class="min-w-0 flex-1">
          <p class="text-xs sm:text-sm font-semibold text-soul-dark truncate">${escapeHtml(p.nombre)}</p>
          <p class="text-[11px] text-gray-500">Costo unit.: <strong>${formatCOP(unitCost)}</strong> · Stock: <strong>${stock}</strong></p>
        </div>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-soul-pastel text-soul-strawberry whitespace-nowrap">
          + Agregar
        </span>
      </button>`;
  }).join("");

  box.classList.remove("hidden");
}

function addComponentToKitForm(idProductoComponente) {
  const piece = getPieceComponentCandidates().find((p) => Number(p.id_producto) === Number(idProductoComponente));
  if (!piece) return;

  const existing = kitFormComponents.find((c) => Number(c.id_producto_componente) === Number(piece.id_producto));
  if (existing) {
    existing.cantidad_usada = Number(existing.cantidad_usada || 1) + 1;
  } else {
    kitFormComponents.push({
      id_producto_componente: Number(piece.id_producto),
      nombre: piece.nombre,
      stock_actual: Number(piece.stock_actual || 0),
      costo_unitario: Number(piece.costo_produccion || 0),
      cantidad_usada: 1
    });
  }

  const input = document.getElementById("kit-comp-search-input");
  const box = document.getElementById("kit-comp-suggestions");
  if (input) input.value = "";
  if (box) box.classList.add("hidden");

  renderKitFormComponentsList();
}

function updateKitFormComponentQty(index, newQty) {
  const comp = kitFormComponents[index];
  if (!comp) return;
  const qty = Math.max(1, Math.floor(Number(newQty || 1)));
  comp.cantidad_usada = qty;
  renderKitFormComponentsList();
}

function removeKitFormComponent(index) {
  kitFormComponents.splice(index, 1);
  renderKitFormComponentsList();
}

function renderKitFormComponentsList() {
  const listEl = document.getElementById("kit-form-components-list");
  if (!listEl) return;

  if (kitFormComponents.length === 0) {
    listEl.innerHTML = `<p class="text-xs text-gray-400 italic py-2">Busca y selecciona las piezas que conforman este set o ensamble.</p>`;
    syncKitModalCostAndMargin();
    return;
  }

  listEl.innerHTML = kitFormComponents.map((c, idx) => {
    const qty = Math.max(1, Number(c.cantidad_usada || 1));
    const unitCost = Number(c.costo_unitario || 0);
    const rowCost = qty * unitCost;
    return `
      <div class="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-xl bg-soul-cream border border-pink-100 text-xs sm:text-sm">
        <div class="min-w-0 flex-1">
          <p class="font-semibold text-soul-dark truncate">${escapeHtml(c.nombre)}</p>
          <p class="text-[11px] text-gray-500">Stock pieza: ${Number(c.stock_actual || 0)} · Costo ud.: ${formatCOP(unitCost)} · Subtotal costo: <strong>${formatCOP(rowCost)}</strong></p>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <label class="text-[11px] text-gray-500">Cant.:</label>
          <input type="number" min="1" step="1" value="${qty}"
            onchange="updateKitFormComponentQty(${idx}, this.value)"
            class="w-16 px-2 py-1 rounded-lg border border-pink-200 bg-white text-center text-xs font-bold" />
          <button type="button" onclick="removeKitFormComponent(${idx})"
            class="px-2 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold">
            ✕
          </button>
        </div>
      </div>`;
  }).join("");

  syncKitModalCostAndMargin();
}

async function openKitFormModal(kitId = null) {
  const modal = document.getElementById("kit-editor-modal");
  const titleEl = document.getElementById("kit-modal-title");
  const hiddenIdEl = document.getElementById("kit-edit-id");
  const nameEl = document.getElementById("kit-form-name");
  const stockEl = document.getElementById("kit-form-stock");
  const priceEl = document.getElementById("kit-form-price");
  const searchEl = document.getElementById("kit-comp-search-input");
  if (!modal) return;

  if (searchEl) searchEl.value = "";
  document.getElementById("kit-comp-suggestions")?.classList.add("hidden");

  if (kitId) {
    const kit = allProducts.find((p) => Number(p.id_producto) === Number(kitId));
    if (!kit) return;
    kitFormEditingId = Number(kit.id_producto);
    if (titleEl) titleEl.textContent = `Editar Set / Ensamble: ${kit.nombre}`;
    if (hiddenIdEl) hiddenIdEl.value = String(kit.id_producto);
    if (nameEl) nameEl.value = kit.nombre || "";
    if (stockEl) stockEl.value = String(Number(kit.stock_actual || 0));
    if (priceEl) priceEl.value = String(Number(kit.precio_venta || 0));

    const pieces = getPieceComponentCandidates();
    const { data: recetas } = await sb
      .from("recetas")
      .select("*")
      .eq("id_producto", kit.id_producto);

    kitFormComponents = (recetas || []).map((r) => {
      const compId = r.id_producto_componente != null ? Number(r.id_producto_componente) : Number(r.id_insumo);
      const found = pieces.find((p) => Number(p.id_producto) === compId);
      return {
        id_producto_componente: compId,
        nombre: found?.nombre || `Pieza #${compId}`,
        stock_actual: Number(found?.stock_actual || 0),
        costo_unitario: Number(found?.costo_produccion || 0),
        cantidad_usada: Math.max(1, Number(r.cantidad_usada || 1))
      };
    });
  } else {
    kitFormEditingId = null;
    if (titleEl) titleEl.textContent = "Crear Nuevo Set / Ensamble (Categoría 3)";
    if (hiddenIdEl) hiddenIdEl.value = "";
    if (nameEl) nameEl.value = "";
    if (stockEl) stockEl.value = "1";
    if (priceEl) priceEl.value = "0";
    kitFormComponents = [];
  }

  if (priceEl) {
    priceEl.oninput = () => syncKitModalCostAndMargin();
  }

  renderKitFormComponentsList();
  modal.classList.remove("hidden");
  modal.scrollTop = 0;
  syncBodyModalScrollLock();
}

function closeKitFormModal() {
  document.getElementById("kit-editor-modal")?.classList.add("hidden");
  kitFormComponents = [];
  kitFormEditingId = null;
  syncBodyModalScrollLock();
}

async function submitKitFormModal(event) {
  event.preventDefault();
  if (!sb) return;

  const name = (document.getElementById("kit-form-name")?.value || "").trim();
  const stock = Math.max(0, Math.floor(Number(document.getElementById("kit-form-stock")?.value || 0)));
  const price = Math.max(0, Number(document.getElementById("kit-form-price")?.value || 0));
  const calculatedCost = computeKitProductionCost(kitFormComponents);

  if (!name) {
    alert("Escribe el nombre del set o ensamble.");
    return;
  }

  const btn = document.getElementById("btn-submit-kit-form");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Guardando...";
  }

  try {
    let targetKitId = kitFormEditingId;

    if (targetKitId) {
      const { error: updErr } = await sb
        .from("productos")
        .update({
          nombre: name,
          id_categoria: KIT_CATEGORY_ID,
          stock_actual: stock,
          costo_produccion: calculatedCost,
          precio_venta: price
        })
        .eq("id_producto", targetKitId);

      if (updErr) {
        alert("Error actualizando el set: " + updErr.message);
        return;
      }

      await sb.from("recetas").delete().eq("id_producto", targetKitId);
    } else {
      const { data: createdKit, error: insErr } = await sb
        .from("productos")
        .insert({
          nombre: name,
          id_categoria: KIT_CATEGORY_ID,
          stock_actual: stock,
          costo_produccion: calculatedCost,
          precio_venta: price,
          ver_en_catalogo: true
        })
        .select()
        .single();

      if (insErr || !createdKit) {
        alert("Error creando el set: " + (insErr?.message || "No se pudo guardar el set"));
        return;
      }
      targetKitId = Number(createdKit.id_producto);
    }

    if (kitFormComponents.length > 0) {
      const rowsToInsert = kitFormComponents.map((c) => ({
        id_producto: targetKitId,
        id_producto_componente: Number(c.id_producto_componente),
        cantidad_usada: Math.max(1, Number(c.cantidad_usada || 1))
      }));

      let { error: recErr } = await sb.from("recetas").insert(rowsToInsert);
      if (recErr) {
        const fallbackRows = kitFormComponents.map((c) => ({
          id_producto: targetKitId,
          id_insumo: Number(c.id_producto_componente),
          cantidad_usada: Math.max(1, Number(c.cantidad_usada || 1))
        }));
        const retry = await sb.from("recetas").insert(fallbackRows);
        recErr = retry.error;
      }

      if (recErr) {
        alert("Set guardado, pero hubo un error guardando sus componentes: " + recErr.message);
      }
    }

    closeKitFormModal();
    await refreshAllAdminData();
    alert(`Set "${name}" guardado en Categoría 3. Costo bloqueado: ${formatCOP(calculatedCost)}.`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Guardar Set en Categoría 3";
    }
  }
}

// =========================================================================
// CATEGORÍAS (AGREGAR, EDITAR, REASIGNAR PRODUCTOS Y ELIMINAR)
// =========================================================================
function getProductsAssociatedWithCategory(idCategoria) {
  return allProducts.filter(
    (p) => !isHiddenOrArchivedItem(p) && Number(p.id_categoria) === Number(idCategoria)
  );
}

function renderAdminCategoriesSection() {
  const grid = document.getElementById("admin-categories-grid");
  if (!grid) return;

  if (!allCategories.length) {
    grid.innerHTML = `<div class="col-span-full bg-white p-6 rounded-2xl border border-pink-100 text-sm text-gray-400">No se encontraron categorías. Usa el formulario superior para agregar una.</div>`;
    return;
  }

  grid.innerHTML = allCategories.map((cat) => {
    const catId = Number(cat.id_categoria);
    const associatedProducts = getProductsAssociatedWithCategory(catId);
    const totalAssociated = associatedProducts.length;
    const displayableCount = associatedProducts.filter(isStoreDisplayableProduct).length;
    const activeCoverUrl = getCategoryRepresentativeImage(catId);
    const hasCustomCover = Boolean(cat.imagen_url);
    const canDelete = allCategories.length > 1;

    const previewHtml = activeCoverUrl
      ? `<img src="${escapeHtml(activeCoverUrl)}" alt="${escapeHtml(cat.nombre)}" class="w-full h-full object-cover" />`
      : `<div class="w-full h-full bg-gradient-to-br from-soul-pastel via-pink-100 to-soul-cream flex flex-col items-center justify-center p-4 text-center">
           <span class="w-12 h-12 rounded-full bg-white text-soul-strawberry font-brand font-bold text-lg flex items-center justify-center shadow-sm mb-1">GS</span>
           <span class="text-[11px] font-semibold text-soul-strawberry">Sin imagen asignada</span>
         </div>`;

    const deleteButtonHtml = canDelete
      ? `<button type="button" onclick="openDeleteCategoryModal(${catId})"
           class="px-3 py-1.5 rounded-xl bg-red-50 hover:bg-red-100 text-red-700 border border-red-200 text-xs font-semibold transition">
           🗑️ Eliminar
         </button>`
      : `<span class="text-[11px] text-gray-400 italic" title="Debe existir al menos una categoría activa">Única categoría</span>`;

    return `
      <div class="bg-white rounded-2xl p-5 border border-pink-100 shadow-sm flex flex-col justify-between space-y-4">
        <div class="space-y-3">
          <div class="catalog-media-box rounded-2xl border border-pink-100">
            ${previewHtml}
            <span class="absolute top-2.5 left-2.5 px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-white/95 text-soul-strawberry shadow-sm">
              ${hasCustomCover ? "Portada personalizada" : activeCoverUrl ? "Foto de producto" : "Sin foto"}
            </span>
          </div>

          <div>
            <label class="block text-[11px] font-bold uppercase text-gray-400 mb-1">Nombre de Categoría</label>
            <input type="text" id="cat-name-input-${catId}" onchange="saveCategoryDetails(${catId})" value="${escapeHtml(cat.nombre || "")}"
              class="w-full px-3 py-2 rounded-xl border border-pink-200 text-sm font-bold text-soul-dark focus:outline-none focus:ring-2 focus:ring-soul-pink" />
            <p class="text-[11px] text-gray-500 mt-1">
              ${totalAssociated} producto(s) asociado(s) · ${displayableCount} visible(s) en catálogo
            </p>
          </div>
        </div>

        <div class="pt-3 border-t border-pink-50 flex flex-wrap items-center justify-between gap-2">
          <div class="flex flex-wrap items-center gap-1.5">
            <label class="cursor-pointer px-3 py-1.5 rounded-xl bg-soul-pastel hover:bg-pink-100 text-soul-strawberry text-xs font-semibold transition">
              📷 Foto
              <input type="file" accept="image/*" class="hidden" onchange="uploadCategoryCoverImage(event, ${catId})" />
            </label>
            ${deleteButtonHtml}
          </div>
        </div>
      </div>`;
  }).join("");
}

async function submitNewCategory(event) {
  event.preventDefault();
  if (!sb) return;

  const nameInput = document.getElementById("new-cat-name");
  const fileInput = document.getElementById("new-cat-image");
  const btn = document.getElementById("btn-submit-new-category");
  const newName = (nameInput?.value || "").trim();
  const imageFile = fileInput?.files?.[0] || null;

  if (!newName) {
    alert("Escribe el nombre de la nueva categoría.");
    return;
  }

  const duplicate = allCategories.find(
    (c) => normalizeText(c.nombre || "") === normalizeText(newName)
  );
  if (duplicate) {
    alert(`Ya existe una categoría llamada "${duplicate.nombre}".`);
    return;
  }

  if (btn) {
    btn.disabled = true;
    btn.textContent = "Guardando...";
  }

  try {
    const { data: inserted, error: insErr } = await sb
      .from("categorias")
      .insert({ nombre: newName })
      .select()
      .single();

    if (insErr || !inserted) {
      alert("Error creando la categoría: " + (insErr?.message || "No se pudo crear la categoría"));
      return;
    }

    const catId = Number(inserted.id_categoria);

    if (imageFile) {
      try {
        const optimized = await compressImageToWebP(imageFile, {
          maxDimension: 1000,
          targetMaxBytes: 180 * 1024
        });
        const fileName = `cat_${catId}_${Date.now()}.${optimized.ext}`;
        const { error: upErr } = await sb.storage
          .from(STORAGE_BUCKET)
          .upload(fileName, optimized.blob, {
            upsert: true,
            contentType: optimized.mimeType
          });

        if (!upErr) {
          const { data: pub } = sb.storage.from(STORAGE_BUCKET).getPublicUrl(fileName);
          await sb
            .from("categorias")
            .update({ imagen_url: pub.publicUrl })
            .eq("id_categoria", catId);
        }
      } catch (imgErr) {
        console.warn("Categoría creada, pero no se pudo subir la imagen:", imgErr);
      }
    }

    if (nameInput) nameInput.value = "";
    if (fileInput) fileInput.value = "";

    await refreshAllAdminData();
    alert(`✅ Categoría "${newName}" agregada correctamente.`);
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "+ Agregar";
    }
  }
}

function openDeleteCategoryModal(idCategoria) {
  const catId = Number(idCategoria);
  const cat = allCategories.find((c) => Number(c.id_categoria) === catId);
  if (!cat) return;

  const otherCategories = allCategories.filter((c) => Number(c.id_categoria) !== catId);
  if (otherCategories.length === 0) {
    alert("No puedes eliminar la única categoría existente en el catálogo.");
    return;
  }

  const associatedProducts = getProductsAssociatedWithCategory(catId);
  const modal = document.getElementById("delete-category-modal");
  const titleEl = document.getElementById("delete-cat-modal-title");
  const subEl = document.getElementById("delete-cat-modal-subtitle");
  const hiddenIdEl = document.getElementById("delete-cat-source-id");
  const assocBox = document.getElementById("delete-cat-associated-box");
  const emptyBox = document.getElementById("delete-cat-empty-box");
  const summaryEl = document.getElementById("delete-cat-products-summary");
  const previewEl = document.getElementById("delete-cat-products-preview");
  const targetSelect = document.getElementById("delete-cat-target-select");

  if (!modal || !hiddenIdEl || !targetSelect) return;

  hiddenIdEl.value = String(catId);
  if (titleEl) titleEl.textContent = `Eliminar Categoría: "${cat.nombre}"`;
  if (subEl) subEl.textContent = `ID #${catId} · Revisa los productos asociados antes de confirmar.`;

  if (associatedProducts.length > 0) {
    assocBox?.classList.remove("hidden");
    emptyBox?.classList.add("hidden");

    if (summaryEl) {
      summaryEl.textContent = `Hay ${associatedProducts.length} producto(s) asociado(s) a "${cat.nombre}". Selecciona la categoría destino y se moverán automáticamente todos antes de eliminar.`;
    }
    if (previewEl) {
      previewEl.innerHTML = associatedProducts
        .map((p) => `<div class="flex items-center justify-between gap-2 py-0.5 border-b border-amber-100 last:border-b-0"><span class="truncate font-medium">• ${escapeHtml(p.nombre)}</span><span class="text-[11px] text-gray-500 shrink-0">Stock: ${Number(p.stock_actual || 0)}</span></div>`)
        .join("");
    }

    targetSelect.innerHTML = otherCategories
      .map((dest) => {
        const destCount = getProductsAssociatedWithCategory(dest.id_categoria).length;
        return `<option value="${dest.id_categoria}">${escapeHtml(dest.nombre)} (${destCount} producto(s))</option>`;
      })
      .join("");
  } else {
    assocBox?.classList.add("hidden");
    emptyBox?.classList.remove("hidden");
    targetSelect.innerHTML = "";
  }

  modal.classList.remove("hidden");
  modal.scrollTop = 0;
  syncBodyModalScrollLock();
}

function closeDeleteCategoryModal() {
  document.getElementById("delete-category-modal")?.classList.add("hidden");
  syncBodyModalScrollLock();
}

async function confirmDeleteCategoryWithReassign(event) {
  event.preventDefault();
  if (!sb) return;

  const sourceId = Number(document.getElementById("delete-cat-source-id")?.value || 0);
  const sourceCat = allCategories.find((c) => Number(c.id_categoria) === sourceId);
  if (!sourceId || !sourceCat) return;

  const associatedProducts = getProductsAssociatedWithCategory(sourceId);
  const targetId = Number(document.getElementById("delete-cat-target-select")?.value || 0);
  const targetCat = allCategories.find((c) => Number(c.id_categoria) === targetId);

  if (associatedProducts.length > 0) {
    if (!targetId || !targetCat || targetId === sourceId) {
      alert("Selecciona una categoría destino válida para reasignar los productos asociados.");
      return;
    }
  }

  const btn = document.getElementById("btn-confirm-delete-category");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Procesando...";
  }

  try {
    let movedCount = 0;

    if (associatedProducts.length > 0) {
      const productIds = associatedProducts.map((p) => Number(p.id_producto));
      const { data: movedRows, error: moveErr } = await sb
        .from("productos")
        .update({ id_categoria: targetId })
        .in("id_producto", productIds)
        .select("id_producto");

      if (moveErr) {
        alert("No se pudieron reasignar los productos a la categoría destino: " + moveErr.message);
        return;
      }

      movedCount = Array.isArray(movedRows) ? movedRows.length : productIds.length;

      cart.forEach((item) => {
        if (productIds.includes(Number(item.id_producto))) {
          item.id_categoria = targetId;
        }
      });
      saveCart();
    }

    const { error: delErr } = await sb
      .from("categorias")
      .delete()
      .eq("id_categoria", sourceId);

    if (delErr) {
      alert("No se pudo eliminar la categoría: " + delErr.message);
      return;
    }

    if (String(selectedStoreCategory) === String(sourceId)) {
      selectedStoreCategory = associatedProducts.length > 0 && targetId ? String(targetId) : "all";
    }

    closeDeleteCategoryModal();
    await refreshAllAdminData();

    if (movedCount > 0 && targetCat) {
      alert(`✅ Categoría "${sourceCat.nombre}" eliminada y ${movedCount} producto(s) movidos automáticamente a "${targetCat.nombre}".`);
    } else {
      alert(`✅ Categoría "${sourceCat.nombre}" eliminada correctamente.`);
    }
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Confirmar y Eliminar";
    }
  }
}

async function saveCategoryDetails(idCategoria) {
  if (!sb) return;
  const input = document.getElementById(`cat-name-input-${idCategoria}`);
  const newName = (input?.value || "").trim();
  if (!newName) {
    alert("El nombre de la categoría no puede estar vacío.");
    return;
  }

  const { error } = await sb
    .from("categorias")
    .update({ nombre: newName })
    .eq("id_categoria", idCategoria);

  if (error) {
    alert("Error actualizando categoría: " + error.message);
    return;
  }

  await refreshAllAdminData();
  alert("Categoría actualizada correctamente.");
}

async function uploadCategoryCoverImage(event, idCategoria) {
  if (!sb) return;
  const file = event.target.files?.[0];
  if (!file) return;

  const inputEl = event.target;
  const originalSize = file.size;

  try {
    const optimized = await compressImageToWebP(file, {
      maxDimension: 1000,
      targetMaxBytes: 180 * 1024
    });

    const fileName = `cat_${idCategoria}_${Date.now()}.${optimized.ext}`;
    const { error: upErr } = await sb.storage
      .from(STORAGE_BUCKET)
      .upload(fileName, optimized.blob, {
        upsert: true,
        contentType: optimized.mimeType
      });

    if (upErr) {
      alert("Error subiendo imagen de categoría: " + upErr.message);
      return;
    }

    const { data: pub } = sb.storage.from(STORAGE_BUCKET).getPublicUrl(fileName);
    const { error: dbErr } = await sb
      .from("categorias")
      .update({ imagen_url: pub.publicUrl })
      .eq("id_categoria", idCategoria);

    if (dbErr) {
      alert("No se pudo guardar imagen en categoría (verifica que exista la columna imagen_url en 'categorias'): " + dbErr.message);
      return;
    }

    await refreshAllAdminData();
    alert(
      `Portada de categoría actualizada (${formatKB(originalSize)} → ${formatKB(optimized.blob.size)} en ${optimized.ext.toUpperCase()}).`
    );
  } catch (err) {
    alert("No se pudo procesar la imagen de categoría: " + (err?.message || err));
  } finally {
    if (inputEl) inputEl.value = "";
  }
}

async function loadClientsData() {
  if (!sb) return;
  const { data: clientes } = await sb.from("clientes").select("*").order("nombre");
  allClientsCache = clientes || [];
  renderClientsSection();
}

function getClientSegmentLabel(client) {
  const manual = (client.categoria_manual || "").trim();
  const calc = (client.categoria_calculada || "").trim();
  if (manual && normalizeText(manual) !== "regular") return manual;
  if (calc && normalizeText(calc) !== "regular") return calc;
  return manual || calc || "General";
}

function renderClientsSection() {
  const topContainer = document.getElementById("admin-clients-top-categories");
  const inactiveContainer = document.getElementById("admin-clients-inactive-list");
  if (!topContainer || !inactiveContainer) return;

  if (!allClientsCache.length) {
    topContainer.innerHTML = `<p class="text-sm text-gray-400">No hay clientes registrados aún.</p>`;
    inactiveContainer.innerHTML = `<p class="text-sm text-gray-400">Sin clientes para analizar.</p>`;
    renderClientsDirectory();
    return;
  }

  const statsMap = new Map();
  allClientsCache.forEach((c) => {
    statsMap.set(Number(c.id_cliente), {
      client: c,
      ordersCount: 0,
      cashAmount: 0,
      creditAmount: 0,
      totalAmount: 0,
      lastSaleDate: c.ultima_compra ? new Date(c.ultima_compra) : null
    });
  });

  allSalesCache.forEach((v) => {
    const cid = Number(v.id_cliente);
    if (!statsMap.has(cid)) return;
    const st = statsMap.get(cid);
    const amount = getSaleTotalAmount(v);
    st.ordersCount += 1;
    st.totalAmount += amount;
    if (v.tipo_pago === "credito") {
      st.creditAmount += amount;
    } else {
      st.cashAmount += amount;
    }
    const vDate = new Date(v.fecha);
    if (!isNaN(vDate.getTime()) && (!st.lastSaleDate || vDate > st.lastSaleDate)) {
      st.lastSaleDate = vDate;
    }
  });

  const allStats = Array.from(statsMap.values());
  const groupedBySegment = new Map();

  allStats.forEach((st) => {
    const seg = getClientSegmentLabel(st.client);
    if (!groupedBySegment.has(seg)) groupedBySegment.set(seg, []);
    groupedBySegment.get(seg).push(st);
  });

  const segmentsHtml = Array.from(groupedBySegment.entries())
    .map(([segName, list]) => {
      const top3 = [...list].sort((a, b) => b.totalAmount - a.totalAmount).slice(0, 3);
      const rowsHtml = top3
        .map((item, idx) => {
          const medal = idx === 0 ? "🥇" : idx === 1 ? "🥈" : "🥉";
          return `
            <div class="flex items-center justify-between text-xs sm:text-sm py-1.5 px-2.5 rounded-xl bg-soul-cream">
              <span class="font-semibold text-soul-dark truncate">${medal} ${escapeHtml(item.client.nombre)} <span class="text-[11px] text-gray-400">(${item.ordersCount} ped.)</span></span>
              <span class="font-bold text-soul-strawberry whitespace-nowrap ml-2">${formatCOP(item.totalAmount)}</span>
            </div>`;
        })
        .join("");

      return `
        <div class="p-3.5 rounded-2xl border border-pink-100 bg-white space-y-2">
          <p class="text-xs font-bold uppercase tracking-wider text-soul-strawberry">${escapeHtml(segName)}</p>
          <div class="space-y-1.5">${rowsHtml}</div>
        </div>`;
    })
    .join("");

  topContainer.innerHTML = segmentsHtml;

  const nowMs = Date.now();
  const inactiveClients = allStats
    .map((st) => {
      const daysSince = st.lastSaleDate
        ? Math.floor((nowMs - st.lastSaleDate.getTime()) / (1000 * 60 * 60 * 24))
        : 999;
      return { ...st, daysSince };
    })
    .filter((st) => st.daysSince >= 30)
    .sort((a, b) => b.daysSince - a.daysSince);

  if (inactiveClients.length === 0) {
    inactiveContainer.innerHTML = `<div class="p-4 rounded-2xl bg-emerald-50 text-emerald-800 text-xs sm:text-sm font-medium">¡Excelente! Todos tus clientes han comprado en los últimos 30 días.</div>`;
  } else {
    inactiveContainer.innerHTML = inactiveClients
      .map((st) => {
        const lastDateStr = st.lastSaleDate && st.daysSince < 999
          ? st.lastSaleDate.toLocaleDateString("es-CO", { timeZone: "America/Bogota" })
          : "Sin compras registradas";
        return `
          <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-amber-50/70 border border-amber-200/70 text-xs sm:text-sm">
            <div class="min-w-0">
              <p class="font-bold text-soul-dark truncate">${escapeHtml(st.client.nombre)}</p>
              <p class="text-[11px] text-gray-500">Última compra: ${lastDateStr} · Total: ${formatCOP(st.totalAmount)}</p>
            </div>
            <span class="px-2.5 py-1 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800 whitespace-nowrap">
              ${st.daysSince >= 999 ? "+30 días" : `${st.daysSince} días`}
            </span>
          </div>`;
      })
      .join("");
  }

  renderClientsDirectory();
}

function renderClientsDirectory() {
  const tbody = document.getElementById("admin-clients-body");
  if (!tbody) return;

  const q = normalizeText(document.getElementById("admin-clients-search")?.value || "");
  const nowMs = Date.now();

  const statsMap = new Map();
  allClientsCache.forEach((c) => {
    statsMap.set(Number(c.id_cliente), {
      client: c,
      ordersCount: 0,
      cashAmount: 0,
      creditAmount: 0,
      totalAmount: 0,
      lastSaleDate: c.ultima_compra ? new Date(c.ultima_compra) : null
    });
  });

  allSalesCache.forEach((v) => {
    const cid = Number(v.id_cliente);
    if (!statsMap.has(cid)) return;
    const st = statsMap.get(cid);
    const amount = getSaleTotalAmount(v);
    st.ordersCount += 1;
    st.totalAmount += amount;
    if (v.tipo_pago === "credito") {
      st.creditAmount += amount;
    } else {
      st.cashAmount += amount;
    }
    const vDate = new Date(v.fecha);
    if (!isNaN(vDate.getTime()) && (!st.lastSaleDate || vDate > st.lastSaleDate)) {
      st.lastSaleDate = vDate;
    }
  });

  const rows = Array.from(statsMap.values())
    .map((st) => {
      const seg = getClientSegmentLabel(st.client);
      const daysSince = st.lastSaleDate
        ? Math.floor((nowMs - st.lastSaleDate.getTime()) / (1000 * 60 * 60 * 24))
        : 999;
      return { ...st, seg, daysSince };
    })
    .filter((item) => {
      if (!q) return true;
      return (
        normalizeText(item.client.nombre || "").includes(q) ||
        normalizeText(item.seg || "").includes(q)
      );
    })
    .sort((a, b) => b.totalAmount - a.totalAmount);

  tbody.innerHTML = rows.map((item) => {
    const lastStr = item.lastSaleDate && item.daysSince < 999
      ? item.lastSaleDate.toLocaleDateString("es-CO", { timeZone: "America/Bogota" })
      : "—";
    const inactivityBadge = item.daysSince >= 30
      ? `<span class="px-2 py-0.5 rounded-full text-[11px] font-bold bg-amber-100 text-amber-800">${item.daysSince >= 999 ? "Sin compra" : `${item.daysSince}d`}</span>`
      : `<span class="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700">${item.daysSince}d</span>`;

    return `
      <tr>
        <td class="p-3 font-bold text-soul-dark">${escapeHtml(item.client.nombre)}</td>
        <td class="p-3"><span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-soul-pastel text-soul-strawberry">${escapeHtml(item.seg)}</span></td>
        <td class="p-3 font-semibold">${item.ordersCount}</td>
        <td class="p-3 text-emerald-700 font-medium">${formatCOP(item.cashAmount)}</td>
        <td class="p-3 text-amber-700 font-medium">${formatCOP(item.creditAmount)}</td>
        <td class="p-3 text-gray-600">${lastStr}</td>
        <td class="p-3">${inactivityBadge}</td>
      </tr>`;
  }).join("");
}

async function loadAbonosData() {
  if (!sb) return;
  try {
    const { data, error } = await sb.from("abonos_creditos").select("*");
    if (!error && Array.isArray(data)) {
      allAbonosCache = data;
    } else {
      allAbonosCache = [];
    }
  } catch (_err) {
    allAbonosCache = [];
  }
  renderCreditsSection();
}

function getAbonosForSale(idVenta) {
  return allAbonosCache
    .filter((a) => Number(a.id_venta) === Number(idVenta))
    .sort((a, b) => new Date(b.fecha || b.created_at || 0) - new Date(a.fecha || a.created_at || 0));
}

function getSalePaidAmount(sale) {
  const total = getSaleTotalAmount(sale);
  if (sale.tipo_pago !== "credito") return total;
  const abonosSum = getAbonosForSale(sale.id_venta).reduce((acc, a) => acc + Number(a.monto || 0), 0);
  return Math.min(total, Math.max(0, abonosSum));
}

function getSalePendingBalance(sale) {
  if (sale.tipo_pago !== "credito") return 0;
  const total = getSaleTotalAmount(sale);
  const paid = getSalePaidAmount(sale);
  return Math.max(0, total - paid);
}

function renderCreditsSection() {
  const kpiWrap = document.getElementById("credits-summary-kpis");
  const listEl = document.getElementById("credits-list-container");
  const tabBadge = document.getElementById("tab-credits-count");
  if (!listEl) return;

  const creditSales = allSalesCache.filter((v) => v.tipo_pago === "credito");
  const totalPendingAll = creditSales.reduce((acc, v) => acc + getSalePendingBalance(v), 0);
  const activeCreditsCount = creditSales.filter((v) => getSalePendingBalance(v) > 0).length;

  if (tabBadge) {
    tabBadge.textContent = String(activeCreditsCount);
    tabBadge.classList.toggle("hidden", activeCreditsCount === 0);
  }

  if (kpiWrap) {
    kpiWrap.innerHTML = `
      <div class="mobile-total-card bg-white rounded-2xl p-4 sm:p-5 border border-amber-200 shadow-sm">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-amber-700">💳 Saldo Total por Cobrar</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-amber-800 mt-1">${formatCOP(totalPendingAll)}</p>
        <p class="mobile-total-sub text-xs text-gray-500 mt-1">${activeCreditsCount} factura(s) a crédito con saldo pendiente</p>
      </div>
      <div class="mobile-total-card bg-white rounded-2xl p-4 sm:p-5 border border-emerald-200 shadow-sm">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-emerald-700">✅ Total Facturas a Crédito</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-emerald-700 mt-1">${creditSales.length}</p>
        <p class="mobile-total-sub text-xs text-gray-500 mt-1">Se pasan a Contado automáticamente al completar el 100%</p>
      </div>`;
  }

  const q = normalizeText(document.getElementById("credits-search")?.value || "");
  const filtered = creditSales
    .filter((v) => {
      if (!q) return true;
      const clientName = normalizeText(v.clientes?.nombre || "");
      const saleNum = String(v.id_venta || "");
      return clientName.includes(q) || saleNum.includes(q);
    })
    .sort((a, b) => getSalePendingBalance(b) - getSalePendingBalance(a));

  if (filtered.length === 0) {
    listEl.innerHTML = `<div class="bg-white rounded-2xl p-8 border border-pink-100 text-center text-sm text-gray-400">No hay facturas a crédito que coincidan con el filtro.</div>`;
    return;
  }

  listEl.innerHTML = filtered.map((sale) => {
    const total = getSaleTotalAmount(sale);
    const paid = getSalePaidAmount(sale);
    const pending = getSalePendingBalance(sale);
    const pct = total > 0 ? Math.min(100, Math.round((paid / total) * 100)) : 100;
    const isSettled = pending <= 0;
    const fechaStr = new Date(sale.fecha).toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
    const abonos = getAbonosForSale(sale.id_venta);

    const abonosHistoryHtml = abonos.length > 0
      ? `<div class="mt-3 pt-3 border-t border-pink-50 space-y-1">
           <p class="text-[11px] font-bold uppercase text-gray-400">Historial de abonos (${abonos.length})</p>
           ${abonos.map((ab) => {
             const abDate = ab.fecha ? new Date(ab.fecha).toLocaleDateString("es-CO", { timeZone: "America/Bogota" }) : "";
             return `<div class="flex items-center justify-between text-xs text-gray-600 bg-soul-cream px-3 py-1.5 rounded-xl">
               <span>${abDate}${ab.nota ? ` · ${escapeHtml(ab.nota)}` : ""}</span>
               <strong class="text-emerald-700">+${formatCOP(ab.monto)}</strong>
             </div>`;
           }).join("")}
         </div>`
      : `<p class="text-[11px] text-gray-400 mt-2">Sin abonos registrados aún.</p>`;

    return `
      <div class="bg-white rounded-2xl p-5 border ${isSettled ? "border-emerald-200" : "border-pink-100"} shadow-sm space-y-3">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <div class="flex flex-wrap items-center gap-2">
              <span class="font-bold text-soul-strawberry text-base">Factura #${sale.id_venta}</span>
              <span class="font-bold text-soul-dark">${escapeHtml(sale.clientes?.nombre || "Cliente")}</span>
              <span class="text-xs text-gray-400">${fechaStr}</span>
              <span class="px-2.5 py-0.5 rounded-full text-[11px] font-bold ${isSettled ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}">
                ${isSettled ? "Saldada (Contado)" : "Saldo Pendiente"}
              </span>
            </div>
            <p class="text-xs text-gray-600 mt-1">
              Total factura: <strong>${formatCOP(total)}</strong> ·
              Abonado: <strong class="text-emerald-700">${formatCOP(paid)}</strong> ·
              Pendiente: <strong class="${isSettled ? "text-emerald-700" : "text-amber-700"}">${formatCOP(pending)}</strong>
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button type="button" onclick="openInvoiceById(${sale.id_venta})"
              class="px-3 py-2 rounded-xl bg-soul-pastel hover:bg-pink-100 text-soul-strawberry text-xs font-semibold transition">
              Ver Factura
            </button>
            ${!isSettled ? `
              <button type="button" onclick="openCreditAbonoModal(${sale.id_venta})"
                class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-sm transition">
                + Registrar Abono
              </button>` : ""}
          </div>
        </div>

        <div class="space-y-1">
          <div class="flex justify-between text-[11px] font-semibold text-gray-500">
            <span>Progreso de pago</span>
            <span>${pct}%</span>
          </div>
          <div class="credit-progress-track">
            <div class="credit-progress-fill" style="width: ${pct}%"></div>
          </div>
        </div>

        ${abonosHistoryHtml}
      </div>`;
  }).join("");
}

function openCreditAbonoModal(idVenta) {
  const sale = allSalesCache.find((v) => Number(v.id_venta) === Number(idVenta));
  if (!sale) return;

  const total = getSaleTotalAmount(sale);
  const paid = getSalePaidAmount(sale);
  const pending = getSalePendingBalance(sale);

  const titleEl = document.getElementById("credit-modal-title");
  const subEl = document.getElementById("credit-modal-subtitle");
  const bodyEl = document.getElementById("credit-modal-body");
  if (!bodyEl) return;

  if (titleEl) titleEl.textContent = `Abonar a Factura #${sale.id_venta}`;
  if (subEl) subEl.textContent = `${sale.clientes?.nombre || "Cliente"} · Pendiente actual: ${formatCOP(pending)}`;

  bodyEl.innerHTML = `
    <div class="p-3.5 rounded-2xl bg-soul-cream border border-pink-100 text-xs space-y-1">
      <div class="flex justify-between"><span>Total Factura:</span><strong>${formatCOP(total)}</strong></div>
      <div class="flex justify-between"><span>Total Abonado:</span><strong class="text-emerald-700">${formatCOP(paid)}</strong></div>
      <div class="flex justify-between text-sm pt-1 border-t border-pink-100"><span>Saldo Pendiente:</span><strong class="text-amber-700">${formatCOP(pending)}</strong></div>
    </div>

    <form onsubmit="submitCreditAbono(event, ${sale.id_venta})" class="space-y-3">
      <div>
        <label class="block text-xs font-semibold text-gray-700 mb-1">Monto del Abono (COP)</label>
        <input type="number" id="abono-amount-input" min="1" max="${pending}" step="1" value="${pending}" required
          class="w-full px-3.5 py-2.5 rounded-xl border border-pink-200 text-sm font-bold focus:outline-none focus:ring-2 focus:ring-soul-pink" />
        <div class="flex gap-2 mt-2">
          <button type="button" onclick="document.getElementById('abono-amount-input').value=${Math.max(1, Math.round(pending / 2))}"
            class="px-2.5 py-1 rounded-lg bg-soul-pastel text-soul-strawberry text-xs font-semibold">50% (${formatCOP(Math.round(pending / 2))})</button>
          <button type="button" onclick="document.getElementById('abono-amount-input').value=${pending}"
            class="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 text-xs font-semibold">Saldar todo (${formatCOP(pending)})</button>
        </div>
      </div>

      <div>
        <label class="block text-xs font-semibold text-gray-700 mb-1">Nota / Método (opcional)</label>
        <input type="text" id="abono-note-input" placeholder="Ej. Transferencia Nequi, Efectivo..."
          class="w-full px-3.5 py-2 rounded-xl border border-pink-200 text-sm focus:outline-none focus:ring-2 focus:ring-soul-pink" />
      </div>

      <div class="flex justify-end gap-2 pt-2">
        <button type="button" onclick="closeCreditAbonoModal()" class="px-4 py-2 rounded-xl bg-gray-100 text-gray-700 text-xs font-semibold">Cancelar</button>
        <button type="submit" class="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow">Confirmar Abono</button>
      </div>
    </form>
  `;

  const modal = document.getElementById("credit-abono-modal");
  if (modal) {
    modal.classList.remove("hidden");
    modal.scrollTop = 0;
  }
  syncBodyModalScrollLock();
}

function closeCreditAbonoModal() {
  document.getElementById("credit-abono-modal")?.classList.add("hidden");
  syncBodyModalScrollLock();
}

async function submitCreditAbono(event, idVenta) {
  event.preventDefault();
  if (!sb) return;

  const sale = allSalesCache.find((v) => Number(v.id_venta) === Number(idVenta));
  if (!sale) return;

  const pending = getSalePendingBalance(sale);
  const amount = Number(document.getElementById("abono-amount-input")?.value || 0);
  const note = (document.getElementById("abono-note-input")?.value || "").trim();

  if (!Number.isFinite(amount) || amount <= 0) {
    alert("Ingresa un monto de abono válido mayor a 0.");
    return;
  }
  if (amount > pending + 0.01) {
    alert(`El abono no puede superar el saldo pendiente de ${formatCOP(pending)}.`);
    return;
  }

  const { error: insErr } = await sb.from("abonos_creditos").insert({
    id_venta: Number(idVenta),
    monto: amount,
    nota: note || null,
    fecha: new Date().toISOString()
  });

  if (insErr) {
    alert("No se pudo registrar el abono (verifica que exista la tabla abonos_creditos en Supabase): " + insErr.message);
    return;
  }

  const remainingAfter = Math.max(0, pending - amount);
  if (remainingAfter <= 0.01) {
    await sb
      .from("ventas")
      .update({ tipo_pago: "contado" })
      .eq("id_venta", Number(idVenta));
  }

  closeCreditAbonoModal();
  await refreshAllAdminData();

  if (remainingAfter <= 0.01) {
    alert(`¡Abono registrado! La Factura #${idVenta} quedó saldada al 100% y pasó automáticamente a Contado.`);
  } else {
    alert(`Abono de ${formatCOP(amount)} registrado. Saldo restante: ${formatCOP(remainingAfter)}.`);
  }
}

async function loadSalesForAnalytics() {
  if (!sb) return;
  const { data: ventas } = await sb
    .from("ventas")
    .select("id_venta, fecha, tipo_pago, total_venta, id_cliente, clientes(nombre), detalle_ventas(id_detalle, id_producto, cantidad, precio_unitario, subtotal, productos(nombre, costo_produccion, id_categoria))")
    .order("id_venta", { ascending: false });

  allSalesCache = ventas || [];
  renderFacturasSection();
  renderClientsSection();
  renderProductsAndCombosSection();
  renderCreditsSection();
}

function getSaleTotalAmount(sale) {
  const details = Array.isArray(sale?.detalle_ventas) ? sale.detalle_ventas : [];
  if (details.length > 0) {
    return details.reduce((sum, d) => {
      const lineTotal = Number(d.cantidad || 0) * Number(d.precio_unitario || 0);
      return sum + lineTotal;
    }, 0);
  }
  return Number(sale?.total_venta || 0);
}

function getSaleCostAmount(sale) {
  const details = Array.isArray(sale?.detalle_ventas) ? sale.detalle_ventas : [];
  return details.reduce((sum, d) => {
    const qty = Number(d.cantidad || 0);
    const unitCost = Number(d.productos?.costo_produccion ?? 0);
    return sum + qty * unitCost;
  }, 0);
}

function isSaleInPeriod(sale, period) {
  if (!period || period === "historico") return true;
  if (!sale || !sale.fecha) return false;

  const saleParts = getColombiaParts(sale.fecha);
  const nowParts = getColombiaParts(new Date());

  if (period === "hoy") {
    return saleParts.dateStr === nowParts.dateStr;
  }
  if (period === "semana") {
    return saleParts.weekStartStr === nowParts.weekStartStr;
  }
  if (period === "mes") {
    return saleParts.monthPrefix === nowParts.monthPrefix;
  }
  if (period === "anual") {
    return saleParts.y === nowParts.y;
  }
  return true;
}

function getPeriodLabel(period) {
  switch (period) {
    case "hoy": return "Hoy";
    case "semana": return "Esta Semana";
    case "mes": return "Este Mes";
    case "anual": return "Este Año";
    default: return "Histórico / Todo";
  }
}

function setFacturasPeriod(period, btnEl) {
  selectedFacturasPeriod = period;
  document.querySelectorAll(".fac-period-btn").forEach((b) => {
    b.className = "fac-period-btn px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-soul-pastel text-soul-strawberry hover:bg-pink-100 transition";
  });
  if (btnEl) {
    btnEl.className = "fac-period-btn px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-soul-pink text-white shadow-sm transition";
  }
  renderFacturasSection();
}

function renderFacturasSection() {
  const titleEl = document.getElementById("facturas-active-title");
  const kpiGrid = document.getElementById("facturas-kpi-grid");
  const warnEl = document.getElementById("facturas-zero-cost-warning");

  const periodLabel = getPeriodLabel(selectedFacturasPeriod);
  if (titleEl) {
    titleEl.textContent = `🧾 Facturas — ${periodLabel}`;
  }

  const filteredSales = allSalesCache.filter((v) => isSaleInPeriod(v, selectedFacturasPeriod));

  let totalBilled = 0;
  let cashCollected = 0;
  let creditPending = 0;
  let totalCost = 0;
  let missingCostLinesCount = 0;

  filteredSales.forEach((v) => {
    const saleTotal = getSaleTotalAmount(v);
    const saleCost = getSaleCostAmount(v);
    totalBilled += saleTotal;
    totalCost += saleCost;

    if (v.tipo_pago === "credito") {
      const paid = getSalePaidAmount(v);
      const pending = getSalePendingBalance(v);
      cashCollected += paid;
      creditPending += pending;
    } else {
      cashCollected += saleTotal;
    }

    (v.detalle_ventas || []).forEach((d) => {
      const unitCost = Number(d.productos?.costo_produccion ?? 0);
      if (unitCost <= 0) missingCostLinesCount += 1;
    });
  });

  const netProfit = totalBilled - totalCost;

  if (warnEl) {
    if (missingCostLinesCount > 0) {
      warnEl.classList.remove("hidden");
      warnEl.innerHTML =
        `⚠️ <strong>Aviso de costos:</strong> Hay <strong>${missingCostLinesCount}</strong> línea(s) vendida(s) en este periodo con <code>costo_produccion = 0</code> en inventario. ` +
        `La ganancia neta mostrada (${formatCOP(netProfit)}) puede verse más alta hasta completar el costo de producción de esos productos.`;
    } else {
      warnEl.classList.add("hidden");
      warnEl.innerHTML = "";
    }
  }

  if (kpiGrid) {
    kpiGrid.innerHTML = `
      <div class="mobile-total-card bg-soul-cream rounded-2xl p-4 sm:p-5 border border-pink-200">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-soul-strawberry">💰 Total Facturado (${periodLabel})</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-soul-dark mt-1">${formatCOP(totalBilled)}</p>
        <p class="mobile-total-sub text-xs text-gray-500 mt-1">${filteredSales.length} factura(s) en el periodo</p>
      </div>

      <div class="mobile-total-card bg-emerald-50/60 rounded-2xl p-4 sm:p-5 border border-emerald-200">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-emerald-700">💵 Recaudado (Contado + Abonos)</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-emerald-700 mt-1">${formatCOP(cashCollected)}</p>
        <p class="mobile-total-sub text-xs text-gray-500 mt-1">Ingreso efectivo en caja/bancos</p>
      </div>

      <div class="mobile-total-card bg-amber-50/60 rounded-2xl p-4 sm:p-5 border border-amber-200">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-amber-700">⏳ Saldo Pendiente (Crédito)</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold text-amber-800 mt-1">${formatCOP(creditPending)}</p>
        <p class="mobile-total-sub text-xs text-gray-500 mt-1">Por cobrar de facturas a crédito</p>
      </div>

      <div class="mobile-total-card bg-white rounded-2xl p-4 sm:p-5 border border-pink-200 shadow-xs">
        <p class="mobile-total-label text-xs font-bold uppercase tracking-wider text-soul-pink">📈 Ganancia Neta Estimada</p>
        <p class="mobile-total-value text-xl sm:text-2xl font-bold ${netProfit >= 0 ? "text-emerald-600" : "text-red-600"} mt-1">${formatCOP(netProfit)}</p>
        <p class="mobile-total-sub text-xs text-gray-500 mt-1">Facturado (${formatCOP(totalBilled)}) − Costo (${formatCOP(totalCost)})</p>
      </div>`;
  }

  renderFacturasInvoicesTable();
}

function renderFacturasInvoicesTable() {
  const tbody = document.getElementById("facturas-invoices-body");
  const subtitleEl = document.getElementById("facturas-invoices-subtitle");
  if (!tbody) return;

  const periodLabel = getPeriodLabel(selectedFacturasPeriod);
  const q = normalizeText(document.getElementById("facturas-invoices-search")?.value || "");

  const filtered = allSalesCache.filter((v) => {
    if (!isSaleInPeriod(v, selectedFacturasPeriod)) return false;
    if (!q) return true;
    const clientName = normalizeText(v.clientes?.nombre || "");
    const saleNum = String(v.id_venta || "");
    return clientName.includes(q) || saleNum.includes(q);
  });

  if (subtitleEl) {
    subtitleEl.textContent = `Mostrando ${filtered.length} factura(s) · Periodo: ${periodLabel}`;
  }

  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-gray-400">No hay facturas registradas en este periodo o búsqueda.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered.map((v) => {
    const total = getSaleTotalAmount(v);
    const fechaStr = new Date(v.fecha).toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
    const pending = v.tipo_pago === "credito" ? getSalePendingBalance(v) : 0;
    const payBadge = v.tipo_pago === "contado"
      ? `<span class="px-2 py-0.5 rounded-full text-xs bg-emerald-50 text-emerald-700 font-semibold">contado</span>`
      : `<span class="px-2 py-0.5 rounded-full text-xs bg-amber-50 text-amber-700 font-semibold">crédito${pending > 0 ? ` (pend. ${formatCOP(pending)})` : " (saldado)"}</span>`;

    return `
      <tr>
        <td class="p-3 font-bold text-soul-strawberry whitespace-nowrap">#${v.id_venta}</td>
        <td class="p-3 text-gray-600 whitespace-nowrap">${fechaStr}</td>
        <td class="p-3 font-medium text-soul-dark">${escapeHtml(v.clientes?.nombre || "Cliente")}</td>
        <td class="p-3 whitespace-nowrap">${payBadge}</td>
        <td class="p-3 font-bold text-soul-dark whitespace-nowrap">${formatCOP(total)}</td>
        <td class="p-3 text-right whitespace-nowrap space-x-1.5">
          <button type="button" onclick="openInvoiceById(${v.id_venta})"
            class="px-3 py-1 rounded-lg bg-soul-pastel text-soul-strawberry text-xs font-semibold hover:bg-pink-100">
            Ver Factura
          </button>
          <button type="button" onclick="openEditInvoiceModal(${v.id_venta})"
            class="px-3 py-1 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold hover:bg-amber-100">
            Editar
          </button>
          <button type="button" onclick="deleteInvoiceSale(${v.id_venta})"
            class="px-3 py-1 rounded-lg bg-red-50 text-red-700 border border-red-200 text-xs font-semibold hover:bg-red-100">
            Eliminar
          </button>
        </td>
      </tr>`;
  }).join("");
}

function toDatetimeLocalValue(dateInput) {
  const d = dateInput ? new Date(dateInput) : new Date();
  if (isNaN(d.getTime())) return "";
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/Bogota",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit"
  }).formatToParts(d);
  const map = {};
  parts.forEach((p) => { map[p.type] = p.value; });
  return `${map.year}-${map.month}-${map.day}T${map.hour}:${map.minute}`;
}

async function openEditInvoiceModal(idVenta) {
  const sale = allSalesCache.find((v) => Number(v.id_venta) === Number(idVenta));
  if (!sale) {
    alert("No se encontró la factura seleccionada.");
    return;
  }

  const currentToken = ++editInvoiceModalToken;

  let saleDetails = Array.isArray(sale.detalle_ventas) ? [...sale.detalle_ventas] : [];
  if (sb) {
    try {
      const { data: freshDetails, error: detErr } = await sb
        .from("detalle_ventas")
        .select("id_detalle, id_venta, id_producto, cantidad, precio_unitario, subtotal, productos(nombre, costo_produccion, id_categoria)")
        .eq("id_venta", Number(idVenta))
        .order("id_detalle", { ascending: true });

      if (currentToken !== editInvoiceModalToken) return;
      if (!detErr && Array.isArray(freshDetails)) {
        saleDetails = freshDetails;
      }
    } catch (_err) {
      // Usar detalles en caché si falla la consulta fresca
    }
  }

  if (currentToken !== editInvoiceModalToken) return;

  editInvoiceDraft = {
    id_venta: Number(sale.id_venta),
    id_cliente: sale.id_cliente || null,
    clientName: sale.clientes?.nombre || "Cliente",
    fechaLocal: toDatetimeLocalValue(sale.fecha),
    tipo_pago: sale.tipo_pago === "credito" ? "credito" : "contado",
    items: saleDetails.map((d) => {
      const prodObj = allProducts.find((p) => Number(p.id_producto) === Number(d.id_producto));
      const resolvedName = d.productos?.nombre || prodObj?.nombre || (d.id_producto ? `Producto #${d.id_producto}` : "Ítem");
      return {
        id_producto: d.id_producto ? Number(d.id_producto) : null,
        nombre: resolvedName,
        cantidad: Math.max(1, Number(d.cantidad || 1)),
        precio_unitario: Number(d.precio_unitario ?? prodObj?.precio_venta ?? 0),
        costo_unitario: Number(d.productos?.costo_produccion ?? prodObj?.costo_produccion ?? 0)
      };
    })
  };

  if (editInvoiceDraft.items.length === 0) {
    editInvoiceDraft.items.push({
      id_producto: null,
      nombre: "",
      cantidad: 1,
      precio_unitario: Number(sale.total_venta || 0),
      costo_unitario: 0
    });
  }

  document.getElementById("edit-invoice-title").textContent = `Editar Factura #${sale.id_venta}`;
  document.getElementById("edit-invoice-id").value = String(sale.id_venta);
  document.getElementById("edit-invoice-client").value = editInvoiceDraft.clientName;
  document.getElementById("edit-invoice-date").value = editInvoiceDraft.fechaLocal;
  document.getElementById("edit-invoice-payment").value = editInvoiceDraft.tipo_pago;
  document.getElementById("edit-invoice-client-suggestions")?.classList.add("hidden");

  renderEditInvoiceItemsList();
  const modal = document.getElementById("edit-invoice-modal");
  if (modal) {
    modal.classList.remove("hidden");
    modal.scrollTop = 0;
  }
  syncBodyModalScrollLock();
}

function closeEditInvoiceModal() {
  editInvoiceModalToken++;
  document.getElementById("edit-invoice-modal")?.classList.add("hidden");
  editInvoiceDraft = null;
  syncBodyModalScrollLock();
}

function handleEditInvoiceClientInput() {
  const input = document.getElementById("edit-invoice-client");
  const box = document.getElementById("edit-invoice-client-suggestions");
  if (!input || !box || !editInvoiceDraft) return;

  editInvoiceDraft.clientName = input.value;
  const query = normalizeText(input.value);
  const matches = allClientsCache
    .filter((c) => !query || normalizeText(c.nombre || "").includes(query))
    .slice(0, 8);

  if (matches.length === 0) {
    box.classList.add("hidden");
    return;
  }

  box.innerHTML = matches
    .map((c) => `
      <button type="button" class="autocomplete-item" onclick="selectEditInvoiceClient(${c.id_cliente}, '${encodeURIComponent(c.nombre || "")}')">
        <span class="text-xs sm:text-sm font-semibold text-soul-dark truncate">${escapeHtml(c.nombre)}</span>
        <span class="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-soul-pastel text-soul-strawberry whitespace-nowrap">
          ${escapeHtml(getClientSegmentLabel(c))}
        </span>
      </button>`)
    .join("");
  box.classList.remove("hidden");
}

function selectEditInvoiceClient(idCliente, encodedName) {
  const name = decodeURIComponent(encodedName);
  if (!editInvoiceDraft) return;
  editInvoiceDraft.id_cliente = Number(idCliente);
  editInvoiceDraft.clientName = name;
  const input = document.getElementById("edit-invoice-client");
  if (input) input.value = name;
  document.getElementById("edit-invoice-client-suggestions")?.classList.add("hidden");
}

function addEditInvoiceItemRow() {
  if (!editInvoiceDraft) return;
  editInvoiceDraft.items.push({
    id_producto: null,
    nombre: "",
    cantidad: 1,
    precio_unitario: 0,
    costo_unitario: 0
  });
  renderEditInvoiceItemsList();
}

function removeEditInvoiceItemRow(index) {
  if (!editInvoiceDraft) return;
  const item = editInvoiceDraft.items[index];
  if (!item) return;
  const label = item.nombre || `Ítem #${index + 1}`;
  if (!confirm(`¿Quitar "${label}" de esta factura?`)) return;
  editInvoiceDraft.items.splice(index, 1);
  if (editInvoiceDraft.items.length === 0) {
    editInvoiceDraft.items.push({
      id_producto: null,
      nombre: "",
      cantidad: 1,
      precio_unitario: 0,
      costo_unitario: 0
    });
  }
  renderEditInvoiceItemsList();
}

function handleEditInvoiceProductInput(index) {
  if (!editInvoiceDraft || !editInvoiceDraft.items[index]) return;
  const input = document.getElementById(`edit-inv-prod-input-${index}`);
  const box = document.getElementById(`edit-inv-prod-sug-${index}`);
  if (!input || !box) return;

  editInvoiceDraft.items[index].nombre = input.value;
  editInvoiceDraft.items[index].id_producto = null;

  const query = normalizeText(input.value);
  const activeProds = allProducts.filter((p) => !isHiddenOrArchivedItem(p));
  const matches = query
    ? activeProds.filter((p) => normalizeText(p.nombre || "").includes(query))
    : activeProds.slice(0, 10);

  if (matches.length === 0) {
    box.classList.add("hidden");
    return;
  }

  box.innerHTML = matches.slice(0, 12).map((p) => `
    <button type="button" class="autocomplete-item" onclick="selectEditInvoiceProduct(${index}, ${p.id_producto})">
      <div class="min-w-0 flex-1">
        <p class="text-xs font-semibold text-soul-dark truncate">${escapeHtml(p.nombre)}</p>
        <p class="text-[11px] text-soul-strawberry font-bold">${formatCOP(p.precio_venta)}</p>
      </div>
      <span class="px-2 py-0.5 rounded-full text-[10px] font-bold bg-soul-pastel text-soul-strawberry whitespace-nowrap">
        Stock: ${Number(p.stock_actual || 0)}
      </span>
    </button>`).join("");

  box.classList.remove("hidden");
}

function selectEditInvoiceProduct(index, idProducto) {
  if (!editInvoiceDraft || !editInvoiceDraft.items[index]) return;
  const prod = allProducts.find((p) => Number(p.id_producto) === Number(idProducto));
  if (!prod) return;

  editInvoiceDraft.items[index].id_producto = Number(prod.id_producto);
  editInvoiceDraft.items[index].nombre = prod.nombre;
  editInvoiceDraft.items[index].precio_unitario = Number(prod.precio_venta || 0);
  editInvoiceDraft.items[index].costo_unitario = Number(prod.costo_produccion || 0);

  document.getElementById(`edit-inv-prod-sug-${index}`)?.classList.add("hidden");
  renderEditInvoiceItemsList();
}

function updateEditInvoiceItemField(index, field, rawVal) {
  if (!editInvoiceDraft || !editInvoiceDraft.items[index]) return;
  if (field === "cantidad") {
    editInvoiceDraft.items[index].cantidad = Math.max(1, Math.floor(Number(rawVal || 1)));
  } else if (field === "precio_unitario") {
    editInvoiceDraft.items[index].precio_unitario = Math.max(0, Number(rawVal || 0));
  } else if (field === "nombre") {
    editInvoiceDraft.items[index].nombre = rawVal;
  }
  updateEditInvoiceTotalsPreview();
}

function updateEditInvoiceTotalsPreview() {
  if (!editInvoiceDraft) return;
  let total = 0;
  let cost = 0;

  editInvoiceDraft.items.forEach((item) => {
    const qty = Math.max(1, Number(item.cantidad || 1));
    const price = Math.max(0, Number(item.precio_unitario || 0));
    const unitCost = Math.max(0, Number(item.costo_unitario || 0));
    total += qty * price;
    cost += qty * unitCost;
  });

  const profit = total - cost;
  const totalEl = document.getElementById("edit-invoice-total-preview");
  const costEl = document.getElementById("edit-invoice-cost-preview");
  const profitEl = document.getElementById("edit-invoice-profit-preview");

  if (totalEl) totalEl.textContent = formatCOP(total);
  if (costEl) costEl.textContent = formatCOP(cost);
  if (profitEl) {
    profitEl.textContent = formatCOP(profit);
    profitEl.className = `ml-1 font-bold ${profit >= 0 ? "text-emerald-600" : "text-red-600"}`;
  }
}

function renderEditInvoiceItemsList() {
  const listEl = document.getElementById("edit-invoice-items-list");
  if (!listEl || !editInvoiceDraft) return;

  listEl.innerHTML = editInvoiceDraft.items.map((item, idx) => {
    const lineSub = Math.max(1, Number(item.cantidad || 1)) * Math.max(0, Number(item.precio_unitario || 0));
    return `
      <div class="p-3 rounded-2xl bg-soul-cream border border-pink-100 grid grid-cols-1 sm:grid-cols-12 gap-2.5 items-center">
        <div class="sm:col-span-5 relative edit-inv-prod-wrapper">
          <label class="block text-[10px] font-bold uppercase text-gray-400 mb-0.5">Producto / Ítem</label>
          <input type="text" id="edit-inv-prod-input-${idx}" value="${escapeHtml(item.nombre || "")}" autocomplete="off"
            oninput="handleEditInvoiceProductInput(${idx})"
            onfocus="handleEditInvoiceProductInput(${idx})"
            onkeydown="handleAutocompleteKeydown(event, 'edit-inv-prod-sug-${idx}')"
            placeholder="Buscar producto..."
            class="w-full px-2.5 py-1.5 rounded-xl border border-pink-200 bg-white text-xs sm:text-sm font-semibold text-soul-dark" />
          <div id="edit-inv-prod-sug-${idx}" class="autocomplete-dropdown hidden"></div>
        </div>

        <div class="sm:col-span-2">
          <label class="block text-[10px] font-bold uppercase text-gray-400 mb-0.5">Cant.</label>
          <input type="number" min="1" step="1" value="${item.cantidad}"
            onchange="updateEditInvoiceItemField(${idx}, 'cantidad', this.value)"
            class="w-full px-2 py-1.5 rounded-xl border border-pink-200 bg-white text-center text-xs sm:text-sm font-bold" />
        </div>

        <div class="sm:col-span-2">
          <label class="block text-[10px] font-bold uppercase text-gray-400 mb-0.5">Precio Ud.</label>
          <input type="number" min="0" step="1" value="${item.precio_unitario}"
            onchange="updateEditInvoiceItemField(${idx}, 'precio_unitario', this.value)"
            class="w-full px-2 py-1.5 rounded-xl border border-pink-200 bg-white text-right text-xs sm:text-sm font-semibold" />
        </div>

        <div class="sm:col-span-3 flex items-center justify-between sm:justify-end gap-2 pt-1 sm:pt-4">
          <span class="text-xs sm:text-sm font-bold text-soul-strawberry whitespace-nowrap">${formatCOP(lineSub)}</span>
          <button type="button" onclick="removeEditInvoiceItemRow(${idx})"
            class="px-2 py-1 rounded-lg bg-red-50 hover:bg-red-100 text-red-700 text-xs font-bold" title="Quitar ítem">
            ✕
          </button>
        </div>
      </div>`;
  }).join("");

  updateEditInvoiceTotalsPreview();
}

async function resolveOrCreateClientId(clientName, preferredId = null) {
  const cleanName = (clientName || "").trim() || "Cliente Mostrador";
  const exactExisting = allClientsCache.find(
    (c) => normalizeText(c.nombre || "") === normalizeText(cleanName)
  );
  if (exactExisting) return Number(exactExisting.id_cliente);

  if (preferredId) {
    const byId = allClientsCache.find((c) => Number(c.id_cliente) === Number(preferredId));
    if (byId && normalizeText(byId.nombre || "") === normalizeText(cleanName)) {
      return Number(byId.id_cliente);
    }
  }

  const { data: created, error } = await sb
    .from("clientes")
    .insert({ nombre: cleanName })
    .select()
    .single();

  if (error || !created) {
    throw new Error("No se pudo guardar el cliente: " + (error?.message || "Error desconocido"));
  }
  return Number(created.id_cliente);
}

function parseColombiaLocalToIso(localStr) {
  if (!localStr) return new Date().toISOString();
  const normalized = localStr.length === 16 ? `${localStr}:00` : localStr;
  const parsed = new Date(`${normalized}-05:00`);
  return isNaN(parsed.getTime()) ? new Date().toISOString() : parsed.toISOString();
}

async function submitEditInvoiceModal(event) {
  event.preventDefault();
  if (!sb || !editInvoiceDraft) return;

  const idVenta = Number(editInvoiceDraft.id_venta);
  const clientName = (document.getElementById("edit-invoice-client")?.value || "").trim();
  const fechaLocal = document.getElementById("edit-invoice-date")?.value || "";
  const tipoPago = document.getElementById("edit-invoice-payment")?.value === "credito" ? "credito" : "contado";

  const validItems = editInvoiceDraft.items
    .map((item) => {
      let prodId = item.id_producto ? Number(item.id_producto) : null;
      if (!prodId && item.nombre) {
        const matchProd = allProducts.find((p) => normalizeText(p.nombre || "") === normalizeText(item.nombre));
        if (matchProd) prodId = Number(matchProd.id_producto);
      }
      const qty = Math.max(1, Math.floor(Number(item.cantidad || 1)));
      const unitPrice = Math.max(0, Number(item.precio_unitario || 0));
      return {
        id_producto: prodId,
        nombre: (item.nombre || "").trim(),
        cantidad: qty,
        precio_unitario: unitPrice,
        subtotal: qty * unitPrice
      };
    })
    .filter((i) => i.id_producto || i.nombre);

  if (validItems.length === 0) {
    alert("La factura debe tener al menos un ítem válido.");
    return;
  }

  const btn = document.getElementById("btn-submit-edit-invoice");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Guardando...";
  }

  try {
    const idCliente = await resolveOrCreateClientId(clientName, editInvoiceDraft.id_cliente);
    const totalVenta = validItems.reduce((sum, i) => sum + i.subtotal, 0);
    const fechaIso = parseColombiaLocalToIso(fechaLocal);

    const { error: updSaleErr } = await sb
      .from("ventas")
      .update({
        id_cliente: idCliente,
        fecha: fechaIso,
        tipo_pago: tipoPago,
        total_venta: totalVenta
      })
      .eq("id_venta", idVenta);

    if (updSaleErr) {
      alert("Error actualizando la factura en Supabase: " + updSaleErr.message);
      return;
    }

    const { error: delDetErr } = await sb
      .from("detalle_ventas")
      .delete()
      .eq("id_venta", idVenta);

    if (delDetErr) {
      alert("Error reemplazando los ítems de la factura: " + delDetErr.message);
      return;
    }

    const itemsWithProduct = validItems.filter((i) => Boolean(i.id_producto));
    if (itemsWithProduct.length > 0) {
      const insertPayload = itemsWithProduct.map((i) => ({
        id_venta: idVenta,
        id_producto: i.id_producto,
        cantidad: i.cantidad,
        precio_unitario: i.precio_unitario
      }));

      const { error: insDetErr } = await sb
        .from("detalle_ventas")
        .insert(insertPayload);

      if (insDetErr) {
        alert("Factura actualizada, pero hubo un error guardando los detalles: " + insDetErr.message);
        return;
      }
    }

    closeEditInvoiceModal();
    await refreshAllAdminData();
    alert(`Factura #${idVenta} actualizada correctamente en Supabase.`);
  } catch (err) {
    alert(err.message || "No se pudieron guardar los cambios de la factura.");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Guardar Cambios en Factura";
    }
  }
}

async function deleteInvoiceSale(idVenta) {
  if (!sb) return;
  const sale = allSalesCache.find((v) => Number(v.id_venta) === Number(idVenta));
  const clientLabel = sale?.clientes?.nombre || "Cliente";
  const totalLabel = sale ? formatCOP(getSaleTotalAmount(sale)) : "";

  if (
    !confirm(
      `⚠️ Confirmación obligatoria:\n\n¿Seguro que deseas ELIMINAR PERMANENTEMENTE la Factura #${idVenta} (${clientLabel}${totalLabel ? ` · ${totalLabel}` : ""})?\nEsta acción borrará la factura y sus detalles de la base de datos y no se puede deshacer.`
    )
  ) {
    return;
  }

  try {
    let delErr = null;
    const { error: rpcErr } = await sb.rpc("eliminar_venta_y_reajustar", {
      p_id_venta: Number(idVenta)
    });

    if (rpcErr) {
      // Fallback directo si aún no se ha ejecutado el SQL de RPC
      await sb.from("abonos_creditos").delete().eq("id_venta", Number(idVenta));
      await sb.from("detalle_ventas").delete().eq("id_venta", Number(idVenta));
      const { error: delSaleErr } = await sb.from("ventas").delete().eq("id_venta", Number(idVenta));
      delErr = delSaleErr;
    }

    if (delErr) {
      alert("No se pudo eliminar la factura: " + delErr.message);
      return;
    }

    allSalesCache = allSalesCache.filter((v) => Number(v.id_venta) !== Number(idVenta));
    renderFacturasSection();
    renderCreditsSection();

    if (Number(currentModalSaleId) === Number(idVenta)) {
      closeInvoiceModal();
    }

    await refreshAllAdminData();
    alert(`Factura #${idVenta} eliminada correctamente.`);
  } catch (err) {
    alert("Error eliminando la factura: " + (err?.message || "Error desconocido"));
  }
}

function renderProductsAndCombosSection() {
  const grid = document.getElementById("admin-products-analysis-grid");
  if (!grid) return;

  const productStats = new Map();
  const comboStats = new Map();

  allSalesCache.forEach((v) => {
    (v.detalle_ventas || []).forEach((d) => {
      const prodId = Number(d.id_producto);
      const prodObj = allProducts.find((p) => Number(p.id_producto) === prodId);
      const name = d.productos?.nombre || prodObj?.nombre || `Producto #${prodId}`;
      const qty = Number(d.cantidad || 0);
      const revenue = qty * Number(d.precio_unitario || 0);
      const unitCost = Number(d.productos?.costo_produccion ?? prodObj?.costo_produccion ?? 0);
      const profit = revenue - qty * unitCost;

      const isCombo =
        Number(d.productos?.id_categoria) === KIT_CATEGORY_ID ||
        Number(prodObj?.id_categoria) === KIT_CATEGORY_ID ||
        /\b(kit|combo|set|ensamble|pack|duo|dúo|trio|trío)\b/i.test(name);

      if (isCombo) {
        if (!comboStats.has(prodId)) {
          comboStats.set(prodId, { id: prodId, name, units: 0, revenue: 0, profit: 0, orders: 0 });
        }
        const cs = comboStats.get(prodId);
        cs.units += qty;
        cs.revenue += revenue;
        cs.profit += profit;
        cs.orders += 1;
      } else {
        if (!productStats.has(prodId)) {
          productStats.set(prodId, { id: prodId, name, units: 0, revenue: 0, profit: 0 });
        }
        const ps = productStats.get(prodId);
        ps.units += qty;
        ps.revenue += revenue;
        ps.profit += profit;
      }
    });
  });

  const topProducts = Array.from(productStats.values())
    .sort((a, b) => b.units - a.units || b.revenue - a.revenue)
    .slice(0, 8);

  const topCombos = Array.from(comboStats.values())
    .sort((a, b) => b.revenue - a.revenue || b.units - a.units);

  const productsHtml = topProducts.length
    ? topProducts.map((p, i) => `
        <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-soul-cream border border-pink-100 text-xs sm:text-sm">
          <div class="min-w-0">
            <p class="font-bold text-soul-dark truncate">#${i + 1} ${escapeHtml(p.name)}</p>
            <p class="text-[11px] text-gray-500">Unidades vendidas: <strong>${p.units}</strong> · Ganancia: <strong class="text-emerald-700">${formatCOP(p.profit)}</strong></p>
          </div>
          <span class="font-bold text-soul-strawberry whitespace-nowrap">${formatCOP(p.revenue)}</span>
        </div>`).join("")
    : `<p class="text-xs text-gray-400">Aún no hay ventas de productos registradas.</p>`;

  const combosHtml = topCombos.length
    ? topCombos.map((c, i) => `
        <div class="flex items-center justify-between gap-3 p-3 rounded-2xl bg-soul-cream border border-pink-100 text-xs sm:text-sm">
          <div class="min-w-0">
            <p class="font-bold text-soul-dark truncate">#${i + 1} ${escapeHtml(c.name)}</p>
            <p class="text-[11px] text-gray-500">${c.units} set(s) en ${c.orders} pedido(s) · Ganancia: <strong class="text-emerald-700">${formatCOP(c.profit)}</strong></p>
          </div>
          <span class="font-bold text-soul-strawberry whitespace-nowrap">${formatCOP(c.revenue)}</span>
        </div>`).join("")
    : `<p class="text-xs text-gray-400">Aún no hay ventas de sets o ensambles registrados.</p>`;

  grid.innerHTML = `
    <div class="bg-white rounded-2xl p-5 sm:p-6 border border-pink-100 shadow-sm space-y-3">
      <div>
        <h3 class="font-bold text-lg text-soul-dark">⭐️ Productos Estrella (Más Vendidos)</h3>
        <p class="text-xs text-gray-500">Ranking por unidades vendidas e ingresos generados</p>
      </div>
      <div class="space-y-2">${productsHtml}</div>
    </div>

    <div class="bg-white rounded-2xl p-5 sm:p-6 border border-pink-100 shadow-sm space-y-3">
      <div>
        <h3 class="font-bold text-lg text-soul-dark">🧩 Desempeño de Sets &amp; Ensambles</h3>
        <p class="text-xs text-gray-500">Ingresos y margen de sets/ensambles facturados</p>
      </div>
      <div class="space-y-2">${combosHtml}</div>
    </div>`;
}


// =========================================================================
// NUEVO MENÚ LATERAL (PC PLEGABLE + MÓVIL DESPLEGABLE STICKY)
// =========================================================================
const GS_SECTION_LABELS = {
  inventario: "📦 Inventario",
  insumos: "🧪 Insumos",
  pos: "🛍️ Registrar Venta",
  cotizador: "🧮 Cotizaciones",
  creditos: "💳 Créditos",
  facturas: "🧾 Facturas",
  pedidos: "📥 Pedidos Web",
  categorias: "🏷️ Categorías",
  clientes: "👥 Clientes",
  estrella: "⭐️ Productos & Combos"
};

function toggleDesktopSidebar() {
  const sidebar = document.getElementById("gs-admin-sidebar");
  const label = document.getElementById("gs-desktop-toggle-label");
  if (!sidebar) return;
  const collapsed = sidebar.classList.toggle("gs-sidebar-collapsed");
  if (label) {
    label.textContent = collapsed ? "◨ Mostrar menú" : "◧ Ocultar menú";
  }
}

function toggleMobileAdminMenu() {
  const sidebar = document.getElementById("gs-admin-sidebar");
  const backdrop = document.getElementById("gs-mobile-sidebar-backdrop");
  const chevron = document.getElementById("gs-mobile-menu-chevron");
  if (!sidebar) return;
  const open = sidebar.classList.toggle("gs-mobile-open");
  if (backdrop) backdrop.classList.toggle("hidden", !open);
  if (chevron) chevron.textContent = open ? "Cerrar ▴" : "Menú ▾";
}

function closeMobileAdminMenu() {
  const sidebar = document.getElementById("gs-admin-sidebar");
  const backdrop = document.getElementById("gs-mobile-sidebar-backdrop");
  const chevron = document.getElementById("gs-mobile-menu-chevron");
  if (sidebar) sidebar.classList.remove("gs-mobile-open");
  if (backdrop) backdrop.classList.add("hidden");
  if (chevron) chevron.textContent = "Menú ▾";
}

// Sobrescribir switchAdminTab para el menú lateral limpio
switchAdminTab = function(tabName) {
  document.querySelectorAll(".admin-panel").forEach((p) => p.classList.add("hidden"));
  const target = document.getElementById(`panel-${tabName}`);
  if (target) target.classList.remove("hidden");

  document.querySelectorAll(".gs-nav-item.admin-tab").forEach((b) => {
    b.classList.remove("active");
  });
  const activeTab = document.getElementById(`tab-${tabName}`);
  if (activeTab) activeTab.classList.add("active");

  const mobileLabel = document.getElementById("gs-mobile-current-section");
  if (mobileLabel) mobileLabel.textContent = GS_SECTION_LABELS[tabName] || "Panel Admin";

  closeMobileAdminMenu();

  if (tabName === "inventario") {
    renderInventoryValuationKPIs();
    renderAdminInventory();
  } else if (tabName === "insumos") {
    renderAdminInsumos();
  } else if (tabName === "categorias") {
    renderAdminCategoriesSection();
  } else if (tabName === "clientes") {
    renderClientsSection();
  } else if (tabName === "facturas") {
    renderFacturasSection();
  } else if (tabName === "creditos") {
    renderCreditsSection();
  } else if (tabName === "estrella") {
    renderProductsAndCombosSection();
  } else if (tabName === "cotizador") {
    populateQuoteInsumosSelect();
    recalcAdminQuote();
  }
};

// =========================================================================
// CREAR PERFIL DE CLIENTE NUEVO DESDE PESTAÑA CLIENTES
// =========================================================================
async function submitNewClientForm(event) {
  event.preventDefault();
  if (!sb) return;
  const nombre = (document.getElementById("new-cli-nombre")?.value || "").trim();
  const empresa = (document.getElementById("new-cli-empresa")?.value || "").trim();
  const telefono = (document.getElementById("new-cli-telefono")?.value || "").trim();
  const correo = (document.getElementById("new-cli-correo")?.value || "").trim();
  const documento_id = (document.getElementById("new-cli-documento")?.value || "").trim();
  const notas = (document.getElementById("new-cli-notas")?.value || "").trim();

  if (!nombre) {
    alert("El nombre del cliente es obligatorio.");
    return;
  }

  const btn = document.getElementById("btn-submit-new-client");
  if (btn) { btn.disabled = true; btn.textContent = "Guardando..."; }

  try {
    const fullPayload = {
      nombre,
      telefono: telefono || null,
      empresa: empresa || null,
      correo: correo || null,
      documento_id: documento_id || null,
      notas: notas || null
    };
    let { error } = await sb.from("clientes").insert(fullPayload);
    if (error && /column .* does not exist/i.test(error.message || "")) {
      const retry = await sb.from("clientes").insert({
        nombre,
        telefono: telefono || null
      });
      error = retry.error;
    }
    if (error) {
      alert("Error guardando cliente: " + error.message);
      return;
    }
    ["new-cli-nombre", "new-cli-empresa", "new-cli-telefono", "new-cli-correo", "new-cli-documento", "new-cli-notas"].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = "";
    });
    await loadClientsData();
    showCartToast(`✓ Cliente "${nombre}" creado`);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = "+ Guardar Perfil de Cliente"; }
  }
}

// =========================================================================
// POS CON DESCUENTO (% o $), PROPINA Y PAGO INICIAL
// =========================================================================
renderPosItems = function() {
  const list = document.getElementById("pos-items-list");
  if (!list) return;

  let subtotal = 0;
  list.innerHTML = posCart.map((item, idx) => {
    const calc = calculateProductLinePricing(item, item.cantidad);
    subtotal += calc.subtotalFinal;
    const discountBadge = calc.discountApplied
      ? `<span class="ml-1.5 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800">35% dto.</span>`
      : "";
    return `
      <div class="flex items-center justify-between p-2.5 rounded-xl bg-soul-cream text-xs sm:text-sm gap-2">
        <span class="min-w-0 truncate"><strong>${escapeHtml(item.nombre)}</strong> x${item.cantidad}${discountBadge}</span>
        <div class="flex items-center gap-3 shrink-0">
          <span class="font-bold text-soul-strawberry">${formatCOP(calc.subtotalFinal)}</span>
          <button onclick="removePosItem(${idx})" class="text-red-500 font-bold" title="Quitar">X</button>
        </div>
      </div>`;
  }).join("");

  const descTipo = document.getElementById("pos-discount-type")?.value || "fijo";
  const descVal = Math.max(0, Number(document.getElementById("pos-discount-value")?.value || 0));
  const propina = Math.max(0, Number(document.getElementById("pos-tip-value")?.value || 0));
  const pagoInicial = Math.max(0, Number(document.getElementById("pos-initial-payment")?.value || 0));

  const descMonto = descTipo === "porcentaje"
    ? Math.round(subtotal * Math.min(100, descVal) / 100)
    : Math.min(subtotal, descVal);

  const totalFinal = Math.max(0, subtotal - descMonto + propina);
  const saldoPendiente = Math.max(0, totalFinal - pagoInicial);

  const setT = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  setT("pos-subtotal-display", formatCOP(subtotal));
  setT("pos-discount-display", "-" + formatCOP(descMonto));
  setT("pos-tip-display", formatCOP(propina));
  setT("pos-total-display", formatCOP(totalFinal));
  setT("pos-initial-paid-display", formatCOP(pagoInicial));
  setT("pos-balance-display", formatCOP(saldoPendiente));
};

submitPosSale = async function() {
  if (!sb) return;
  const clientName = (document.getElementById("pos-client-name")?.value || "").trim() || "Mostrador";
  const payType = document.getElementById("pos-payment-type")?.value || "contado";
  if (posCart.length === 0) {
    alert("Agrega al menos un producto a la venta.");
    return;
  }
  const descTipo = document.getElementById("pos-discount-type")?.value || "fijo";
  const descVal = Math.max(0, Number(document.getElementById("pos-discount-value")?.value || 0));
  const propina = Math.max(0, Number(document.getElementById("pos-tip-value")?.value || 0));
  const pagoInicial = Math.max(0, Number(document.getElementById("pos-initial-payment")?.value || 0));

  const normalizedItems = posCart.map((item) => {
    const calc = calculateProductLinePricing(item, item.cantidad);
    return {
      id_producto: item.id_producto,
      cantidad: item.cantidad,
      precio_unitario: calc.effectiveUnitPrice
    };
  });

  let { data, error } = await sb.rpc("registrar_venta_web_admin", {
    p_cliente_nombre: clientName,
    p_tipo_pago: payType,
    p_items: normalizedItems,
    p_valor_pagado_inicial: pagoInicial,
    p_propina: propina,
    p_descuento_tipo: descTipo,
    p_descuento_valor: descVal
  });

  if (error && /function .* does not exist/i.test(error.message || "")) {
    const retry = await sb.rpc("registrar_venta_web_admin", {
      p_cliente_nombre: clientName,
      p_tipo_pago: payType,
      p_items: normalizedItems
    });
    data = retry.data;
    error = retry.error;
  }

  if (error) {
    alert("Error registrando venta: " + error.message);
    return;
  }

  const numFac = data?.numero_factura || data?.id_venta || "";
  alert(`Venta registrada con éxito. Factura consecutiva #${numFac} creada.`);
  posCart = [];
  ["pos-client-name", "pos-product-search", "pos-selected-product-id"].forEach((id) => {
    const el = document.getElementById(id); if (el) el.value = "";
  });
  ["pos-discount-value", "pos-tip-value", "pos-initial-payment"].forEach((id) => {
    const el = document.getElementById(id); if (el) el.value = "0";
  });
  renderPosItems();
  await refreshAllAdminData();
};

// =========================================================================
// COTIZADOR ADMINISTRADOR (EXPORTAR Y COMPARTIR IMAGEN)
// =========================================================================
let quoteInsumosList = [];

function populateQuoteInsumosSelect() {
  const sel = document.getElementById("cot-insumo-select");
  if (!sel) return;
  const opts = (allInsumosCache || []).map((ins) => {
    const uCost = getInsumoUnitCost(ins);
    return `<option value="${ins.id_insumo}">${escapeHtml(ins.nombre)} (${formatCOP(uCost)} / ${escapeHtml(ins.unidad_medida || "ud")})</option>`;
  }).join("");
  sel.innerHTML = `<option value="">-- Elegir insumo de GS --</option>` + opts;
}

function addCatalogInsumoToQuote() {
  const id = Number(document.getElementById("cot-insumo-select")?.value || 0);
  const qty = Number(document.getElementById("cot-insumo-qty")?.value || 0);
  const ins = (allInsumosCache || []).find((i) => Number(i.id_insumo) === id);
  if (!ins || qty <= 0) {
    alert("Selecciona un insumo y una cantidad mayor a 0.");
    return;
  }
  const uCost = getInsumoUnitCost(ins);
  quoteInsumosList.push({
    nombre: ins.nombre,
    detalle: `${qty} ${ins.unidad_medida || "ud"} × ${formatCOP(uCost)}`,
    subtotal: uCost * qty
  });
  renderQuoteInsumosList();
  recalcAdminQuote();
}

function addCustomInsumoToQuote() {
  const name = (document.getElementById("cot-extra-name")?.value || "").trim();
  const cost = Math.max(0, Number(document.getElementById("cot-extra-cost")?.value || 0));
  if (!name || cost <= 0) {
    alert("Ingresa nombre y costo del insumo adicional.");
    return;
  }
  quoteInsumosList.push({ nombre: name, detalle: "Adicional", subtotal: cost });
  document.getElementById("cot-extra-name").value = "";
  document.getElementById("cot-extra-cost").value = "0";
  renderQuoteInsumosList();
  recalcAdminQuote();
}

function removeQuoteInsumo(idx) {
  quoteInsumosList.splice(idx, 1);
  renderQuoteInsumosList();
  recalcAdminQuote();
}

function renderQuoteInsumosList() {
  const box = document.getElementById("cot-insumos-list");
  if (!box) return;
  if (!quoteInsumosList.length) {
    box.innerHTML = `<p class="text-xs text-gray-400 italic">Sin insumos agregados aún.</p>`;
    return;
  }
  box.innerHTML = quoteInsumosList.map((it, i) => `
    <div class="flex items-center justify-between px-3 py-2 rounded-xl bg-white border border-pink-100 text-xs">
      <span><strong>${escapeHtml(it.nombre)}</strong> <span class="text-gray-400">(${escapeHtml(it.detalle)})</span></span>
      <div class="flex items-center gap-2">
        <strong class="text-soul-strawberry">${formatCOP(Math.round(it.subtotal))}</strong>
        <button type="button" onclick="removeQuoteInsumo(${i})" class="text-red-500 font-bold">✕</button>
      </div>
    </div>`).join("");
}

function recalcAdminQuote() {
  const cliente = (document.getElementById("cot-cliente")?.value || "").trim() || "—";
  const color = (document.getElementById("cot-color")?.value || "").trim() || "—";
  const peso = Math.max(0, Number(document.getElementById("cot-peso")?.value || 0));
  const gananciaPct = Math.max(0, Number(document.getElementById("cot-ganancia-pct")?.value || 0));
  const errorPct = Math.max(0, Number(document.getElementById("cot-error-pct")?.value || 0));
  const costosFijos = Math.max(0, Number(document.getElementById("cot-costos-fijos")?.value || 0));
  const costosVars = Math.max(0, Number(document.getElementById("cot-costos-vars")?.value || 0));
  const manoObra = Math.max(0, Number(document.getElementById("cot-mano-obra")?.value || 0));
  const postprod = Math.max(0, Number(document.getElementById("cot-postprod")?.value || 0));

  const insumosTotal = quoteInsumosList.reduce((acc, it) => acc + Number(it.subtotal || 0), 0);
  const baseGastos = insumosTotal + costosFijos + costosVars + manoObra + postprod;
  const totalGastos = Math.round(baseGastos * (1 + errorPct / 100));
  const totalGanancia = Math.round(totalGastos * (gananciaPct / 100));
  const precioFinal = totalGastos + totalGanancia;

  const saloPct = Math.max(0, Number(document.getElementById("cot-split-salo")?.value || 0));
  const yoPct = Math.max(0, Number(document.getElementById("cot-split-yo")?.value || 0));
  const empPct = Math.max(0, Number(document.getElementById("cot-split-empresa")?.value || 0));

  const setT = (id, v) => { const e = document.getElementById(id); if (e) e.textContent = v; };
  setT("cot-card-meta", `Cliente: ${cliente} · Color: ${color} · Peso: ${peso} g`);
  setT("cot-out-insumos", formatCOP(Math.round(insumosTotal)));
  setT("cot-out-gastos", formatCOP(totalGastos));
  setT("cot-out-ganancia", formatCOP(totalGanancia));
  setT("cot-out-total", formatCOP(precioFinal));
  setT("cot-out-salo-pct", saloPct);
  setT("cot-out-yo-pct", yoPct);
  setT("cot-out-empresa-pct", empPct);
  setT("cot-out-salo", formatCOP(Math.round(totalGanancia * saloPct / 100)));
  setT("cot-out-yo", formatCOP(Math.round(totalGanancia * yoPct / 100)));
  setT("cot-out-empresa", formatCOP(Math.round(totalGanancia * empPct / 100)));
}

async function exportElementAsImage(elementId, filename, tryShare) {
  const target = document.getElementById(elementId);
  if (!target || typeof window.html2canvas === "undefined") {
    alert("No se pudo generar la imagen en este momento.");
    return;
  }
  const canvas = await window.html2canvas(target, { scale: 2, backgroundColor: "#ffffff", useCORS: true });
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png", 0.95));
  const file = new File([blob], filename, { type: "image/png" });

  if (tryShare && navigator.share && (!navigator.canShare || navigator.canShare({ files: [file] }))) {
    try {
      await navigator.share({ title: filename, files: [file] });
      return;
    } catch (err) {
      if (err && err.name === "AbortError") return;
    }
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showCartToast("✓ Imagen descargada");
}

function exportQuoteImage(tryShare) {
  exportElementAsImage("cotizacion-export-card", `Cotizacion_GS_Creative_Studio_${Date.now()}.png`, tryShare);
}

// =========================================================================
// CUENTA DE COBRO
// =========================================================================
function openCuentaCobroModal() {
  renderCuentaCobroPreview();
  document.getElementById("cuenta-cobro-modal")?.classList.remove("hidden");
  syncBodyModalScrollLock();
}
function closeCuentaCobroModal() {
  document.getElementById("cuenta-cobro-modal")?.classList.add("hidden");
  syncBodyModalScrollLock();
}
function renderCuentaCobroPreview() {
  const box = document.getElementById("cc-export-preview");
  if (!box) return;
  const num = (document.getElementById("cc-numero")?.value || "CC-0001").trim();
  const cli = (document.getElementById("cc-cliente")?.value || "Cliente").trim();
  const con = (document.getElementById("cc-concepto")?.value || "Servicios de impresión 3D").trim();
  const val = Number(document.getElementById("cc-valor")?.value || 0);
  const fecha = new Date().toLocaleDateString("es-CO", { timeZone: "America/Bogota" });
  box.innerHTML = `
    <div class="flex justify-between items-start border-b border-gray-200 pb-3">
      <div>
        <p class="font-brand text-lg font-bold text-soul-dark">CUENTA DE COBRO</p>
        <p class="text-xs text-gray-500">N.° ${escapeHtml(num)} · ${fecha}</p>
      </div>
      <span class="px-2.5 py-1 rounded-full bg-soul-pastel text-soul-strawberry text-xs font-bold">GS Creative Studio</span>
    </div>
    <p><strong>Debe a:</strong> GS Creative Studio (@bygsstudio) · WhatsApp +57 301 9326081</p>
    <p><strong>Cliente:</strong> ${escapeHtml(cli)}</p>
    <p><strong>Por concepto de:</strong> ${escapeHtml(con)}</p>
    <div class="pt-3 border-t border-gray-200 flex justify-between items-center">
      <span class="font-bold text-gray-700">Total a Pagar:</span>
      <span class="text-xl font-bold text-soul-strawberry">${formatCOP(val)}</span>
    </div>`;
}
function exportCuentaCobroImage(tryShare) {
  const num = (document.getElementById("cc-numero")?.value || "CC-0001").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  exportElementAsImage("cc-export-preview", `Cuenta_de_Cobro_${num}.png`, tryShare);
}
