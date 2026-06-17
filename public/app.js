// ============================================================
//   LEAD FINDER — app.js
//   Firebase + OpenStreetMap Overpass API + Leaflet
// ============================================================

// --- Firebase Imports (CDN) ---
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.15.0/firebase-app.js";
import {
  getFirestore,
  collection,
  addDoc,
  getDocs,
  deleteDoc,
  doc,
  serverTimestamp,
  query,
  orderBy
} from "https://www.gstatic.com/firebasejs/12.15.0/firebase-firestore.js";

// --- Firebase Config ---
const firebaseConfig = {
  apiKey: "AIzaSyDKWd2nE8ixaRDpEdnIp3Wg9Q3s0rvoJoA",
  authDomain: "finder-ff123.firebaseapp.com",
  projectId: "finder-ff123",
  storageBucket: "finder-ff123.firebasestorage.app",
  messagingSenderId: "852059336743",
  appId: "1:852059336743:web:1c130b8a681cebabce5e02",
  measurementId: "G-SNJH2XLWFX"
};

const firebaseApp = initializeApp(firebaseConfig);
const db = getFirestore(firebaseApp);

// ============================================================
//   STATE
// ============================================================

let map;
let markers = [];
let allLeads = [];
let filteredLeads = [];
let savedLeads = [];
let activeCardId = null;

// ============================================================
//   MAP INITIALIZATION
// ============================================================

function initMap() {
  map = L.map('map', {
    center: [20.5937, 78.9629], // India fallback center
    zoom: 14,
    zoomControl: false
  });

  // Dark OpenStreetMap tiles
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom: 19
  }).addTo(map);

  // Zoom controls top-right
  L.control.zoom({ position: 'topright' }).addTo(map);

  // Auto-locate on load
  locateMe();
}

// ============================================================
//   GPS LOCATION
// ============================================================

window.locateMe = function () {
  if (!navigator.geolocation) {
    showToast('Geolocation not supported by your browser', 'error');
    return;
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      const { latitude, longitude } = pos.coords;
      map.setView([latitude, longitude], 15);
      showToast('📍 Centered to your location', 'info');
    },
    () => {
      showToast('Could not get your location', 'error');
    }
  );
};

// ============================================================
//   OVERPASS API QUERY
// ============================================================

function buildOverpassQuery(south, west, north, east) {
  const bbox = `${south},${west},${north},${east}`;
  return `
[out:json][timeout:30];
(
  node["name"]["amenity"][!"website"](${bbox});
  node["name"]["shop"][!"website"](${bbox});
  node["name"]["office"][!"website"](${bbox});
  node["name"]["tourism"][!"website"](${bbox});
  node["name"]["healthcare"][!"website"](${bbox});
  node["name"]["craft"][!"website"](${bbox});
  node["name"]["leisure"][!"website"](${bbox});
  node["name"]["food"][!"website"](${bbox});
  way["name"]["amenity"][!"website"](${bbox});
  way["name"]["shop"][!"website"](${bbox});
  way["name"]["office"][!"website"](${bbox});
);
out center;
  `.trim();
}

// Multiple Overpass endpoints — falls back if one is down
const OVERPASS_ENDPOINTS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
];

async function fetchOverpass(query) {
  const body = 'data=' + encodeURIComponent(query);
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };

  for (const endpoint of OVERPASS_ENDPOINTS) {
    try {
      const res = await fetch(endpoint, { method: 'POST', headers, body });
      if (res.ok) return await res.json();
      console.warn(`Endpoint ${endpoint} returned ${res.status}, trying next...`);
    } catch (e) {
      console.warn(`Endpoint ${endpoint} failed:`, e.message);
    }
  }
  throw new Error('All Overpass endpoints failed');
}

window.searchCurrentArea = async function () {
  const btn = document.getElementById('searchBtn');
  btn.disabled = true;

  // Warn if zoomed out too far (bounding box too large = slow/timeout)
  const zoom = map.getZoom();
  if (zoom < 13) {
    showToast('⚠️ Zoom in more for better results (zoom 13+)', 'info');
  }

  const bounds = map.getBounds();
  const south = bounds.getSouth().toFixed(6);
  const west  = bounds.getWest().toFixed(6);
  const north = bounds.getNorth().toFixed(6);
  const east  = bounds.getEast().toFixed(6);

  showLoading(true);
  clearMarkers();

  try {
    const overpassQuery = buildOverpassQuery(south, west, north, east);
    const data = await fetchOverpass(overpassQuery);
    processResults(data.elements);

  } catch (err) {
    console.error('Search error:', err);
    showToast('❌ Failed to fetch data. Try zooming in and searching again.', 'error');
  } finally {
    showLoading(false);
    btn.disabled = false;
  }
};

// ============================================================
//   PROCESS RESULTS
// ============================================================

function processResults(elements) {
  allLeads = [];

  elements.forEach((el) => {
    const tags = el.tags || {};
    const name = tags.name;
    if (!name) return;

    // Skip if has a website
    if (tags.website || tags['contact:website'] || tags.url) return;

    const lat = el.lat ?? el.center?.lat;
    const lon = el.lon ?? el.center?.lon;
    if (!lat || !lon) return;

    const category = getCategory(tags);
    const subcategory = tags.amenity || tags.shop || tags.office || tags.tourism ||
                        tags.healthcare || tags.craft || tags.leisure || '';

    const address = buildAddress(tags);
    const phone   = tags.phone || tags['contact:phone'] || tags['contact:mobile'] || '';
    const hours   = tags.opening_hours || '';
    const osmType = el.type === 'way' ? 'way' : 'node';
    const osmId   = `${osmType}/${el.id}`;
    const osmUrl  = `https://www.openstreetmap.org/${osmId}`;
    const gMapsUrl = `https://www.google.com/maps/search/?api=1&query=${lat},${lon}`;

    const lead = {
      id: osmId,
      name,
      category,
      subcategory,
      address,
      phone,
      hours,
      lat,
      lon,
      osmId,
      osmUrl,
      gMapsUrl,
      tags
    };

    allLeads.push(lead);
  });

  applyFilter();
  updateStats();
  showToast(`✅ Found ${allLeads.length} leads without websites`, 'success');
}

function getCategory(tags) {
  if (tags.amenity === 'restaurant' || tags.amenity === 'cafe' || tags.amenity === 'fast_food') return 'restaurant';
  if (tags.shop) return 'shop';
  if (tags.office) return 'office';
  if (tags.tourism === 'hotel' || tags.tourism === 'guest_house') return 'hotel';
  if (tags.amenity === 'clinic' || tags.amenity === 'doctors' || tags.healthcare) return 'clinic';
  if (tags.amenity === 'beauty' || tags.shop === 'beauty' || tags.shop === 'hairdresser') return 'salon';
  if (tags.leisure === 'fitness_centre' || tags.amenity === 'gym') return 'gym';
  if (tags.amenity === 'school' || tags.amenity === 'college' || tags.amenity === 'university') return 'school';
  if (tags.amenity) return 'amenity';
  return 'other';
}

function buildAddress(tags) {
  const parts = [
    tags['addr:housename'],
    tags['addr:housenumber'],
    tags['addr:street'],
    tags['addr:suburb'],
    tags['addr:city'],
    tags['addr:state']
  ].filter(Boolean);
  return parts.join(', ') || '';
}

// ============================================================
//   FILTER
// ============================================================

window.applyFilter = function () {
  const cat = document.getElementById('categoryFilter').value;
  filteredLeads = cat
    ? allLeads.filter(l => l.category === cat)
    : [...allLeads];

  renderLeads();
  renderMarkers();
};

// ============================================================
//   RENDER LEAD CARDS
// ============================================================

function renderLeads() {
  const list = document.getElementById('leadsList');
  const empty = document.getElementById('emptyState');
  list.innerHTML = '';

  if (filteredLeads.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  // Stats bar
  const stats = document.createElement('div');
  stats.className = 'stats-bar';
  stats.innerHTML = `
    <div class="stat-item">
      <div class="stat-value">${filteredLeads.length}</div>
      <div class="stat-label">Leads Found</div>
    </div>
    <div class="stat-item">
      <div class="stat-value">${filteredLeads.filter(l => l.phone).length}</div>
      <div class="stat-label">Have Phone</div>
    </div>
    <div class="stat-item">
      <div class="stat-value">${filteredLeads.filter(l => l.address).length}</div>
      <div class="stat-label">Have Address</div>
    </div>
  `;
  list.appendChild(stats);

  filteredLeads.forEach((lead, index) => {
    const isSaved = savedLeads.some(s => s.osmId === lead.osmId);
    const card = createLeadCard(lead, isSaved, index);
    list.appendChild(card);
  });

  document.getElementById('resultCount').textContent = filteredLeads.length;
}

function createLeadCard(lead, isSaved, index) {
  const card = document.createElement('div');
  card.className = 'lead-card';
  card.id = `card-${lead.osmId.replace('/', '-')}`;
  card.style.animationDelay = `${Math.min(index * 30, 300)}ms`;

  card.innerHTML = `
    <div class="card-header">
      <div class="card-name">${escapeHtml(lead.name)}</div>
      <span class="card-badge">${formatCategory(lead.subcategory || lead.category)}</span>
    </div>

    ${lead.address ? `
      <div class="card-detail">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/>
        </svg>
        <span>${escapeHtml(lead.address)}</span>
      </div>` : ''}

    ${lead.phone ? `
      <div class="card-detail phone">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 11.23 19.79 19.79 0 0 1 1.61 2.6 2 2 0 0 1 3.6.42h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L7.91 7.91a16 16 0 0 0 6.29 6.29l.95-.95a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/>
        </svg>
        <span>${escapeHtml(lead.phone)}</span>
      </div>` : '<div class="card-detail" style="opacity:0.4; font-size:11px;">📵 No phone listed</div>'}

    ${lead.hours ? `
      <div class="card-detail hours">
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>
        </svg>
        <span>${escapeHtml(lead.hours)}</span>
      </div>` : ''}

    <div class="card-actions">
      <a class="card-link" href="${lead.gMapsUrl}" target="_blank" rel="noopener">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
        Google Maps
      </a>
      <a class="card-link" href="${lead.osmUrl}" target="_blank" rel="noopener">
        <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg>
        OSM
      </a>
      ${lead.phone ? `<button class="btn-copy" onclick="copyContact(event, '${escapeAttr(lead.name)}', '${escapeAttr(lead.phone)}')">📋 Copy</button>` : ''}
      <button class="btn-save ${isSaved ? 'saved' : ''}" id="save-btn-${card.id}"
        onclick="toggleSave(event, '${card.id}')">
        ${isSaved ? '✓ Saved' : '＋ Save'}
      </button>
    </div>
  `;

  // Click card = highlight marker + pan map
  card.addEventListener('click', (e) => {
    if (e.target.closest('a, button')) return;
    focusLead(lead.osmId);
  });

  // Store lead data on card element
  card._lead = lead;

  return card;
}

function formatCategory(cat) {
  if (!cat) return 'Business';
  return cat.charAt(0).toUpperCase() + cat.slice(1).replace(/_/g, ' ');
}

// ============================================================
//   MARKERS
// ============================================================

function renderMarkers() {
  clearMarkers();

  filteredLeads.forEach(lead => {
    const marker = L.marker([lead.lat, lead.lon], {
      icon: createMarkerIcon(false)
    }).addTo(map);

    marker.bindPopup(buildPopupHtml(lead), {
      maxWidth: 260,
      className: 'lead-popup'
    });

    marker.on('click', () => {
      highlightCard(lead.osmId);
    });

    marker._leadId = lead.osmId;
    markers.push(marker);
  });
}

function createMarkerIcon(active) {
  return L.divIcon({
    className: '',
    html: `<div class="custom-marker ${active ? 'active' : ''}"></div>`,
    iconSize: [28, 28],
    iconAnchor: [14, 28],
    popupAnchor: [0, -28]
  });
}

function buildPopupHtml(lead) {
  return `
    <div class="popup-name">${escapeHtml(lead.name)}</div>
    <div class="popup-category">${formatCategory(lead.subcategory || lead.category)}</div>
    ${lead.address ? `<div class="popup-detail">📍 ${escapeHtml(lead.address)}</div>` : ''}
    ${lead.phone   ? `<div class="popup-detail" style="color:#22d3ee">📞 ${escapeHtml(lead.phone)}</div>` : ''}
    <div class="popup-no-website">🚫 No Website</div>
  `;
}

function clearMarkers() {
  markers.forEach(m => map.removeLayer(m));
  markers = [];
}

function focusLead(osmId) {
  const lead = filteredLeads.find(l => l.osmId === osmId);
  if (!lead) return;

  map.panTo([lead.lat, lead.lon]);
  const marker = markers.find(m => m._leadId === osmId);
  if (marker) marker.openPopup();

  highlightCard(osmId);
}

function highlightCard(osmId) {
  // Remove previous highlight
  document.querySelectorAll('.lead-card.active').forEach(c => c.classList.remove('active'));

  const safeId = osmId.replace('/', '-');
  const card = document.getElementById(`card-${safeId}`);
  if (card) {
    card.classList.add('active');
    card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }
}

// ============================================================
//   SAVE TO FIRESTORE
// ============================================================

window.toggleSave = async function (e, cardId) {
  e.stopPropagation();
  const card = document.getElementById(cardId);
  const lead = card?._lead;
  if (!lead) return;

  const btn = document.getElementById(`save-btn-${cardId}`);
  const existing = savedLeads.find(s => s.osmId === lead.osmId);

  if (existing) {
    // Unsave
    try {
      await deleteDoc(doc(db, 'leads', existing.firestoreId));
      savedLeads = savedLeads.filter(s => s.osmId !== lead.osmId);
      btn.textContent = '＋ Save';
      btn.classList.remove('saved');
      updateSavedCount();
      showToast('Lead removed from saved', 'info');
      renderSavedLeads();
    } catch (err) {
      showToast('Failed to remove lead', 'error');
    }
  } else {
    // Save
    try {
      btn.textContent = '...';
      btn.disabled = true;
      const docRef = await addDoc(collection(db, 'leads'), {
        ...lead,
        savedAt: serverTimestamp()
      });
      savedLeads.push({ ...lead, firestoreId: docRef.id });
      btn.textContent = '✓ Saved';
      btn.classList.add('saved');
      btn.disabled = false;
      updateSavedCount();
      showToast('✅ Lead saved to Firebase!', 'success');
      renderSavedLeads();
    } catch (err) {
      console.error(err);
      btn.textContent = '＋ Save';
      btn.disabled = false;
      showToast('Failed to save lead. Check Firestore rules.', 'error');
    }
  }
};

// ============================================================
//   LOAD SAVED LEADS FROM FIRESTORE
// ============================================================

async function loadSavedLeads() {
  try {
    const q = query(collection(db, 'leads'), orderBy('savedAt', 'desc'));
    const snapshot = await getDocs(q);
    savedLeads = snapshot.docs.map(d => ({ ...d.data(), firestoreId: d.id }));
    updateSavedCount();
    renderSavedLeads();
  } catch (err) {
    console.warn('Could not load saved leads:', err.message);
  }
}

function renderSavedLeads() {
  const list = document.getElementById('savedLeadsList');
  const empty = document.getElementById('emptySaved');
  list.innerHTML = '';

  if (savedLeads.length === 0) {
    empty.classList.remove('hidden');
    return;
  }
  empty.classList.add('hidden');

  savedLeads.forEach((lead, index) => {
    const card = document.createElement('div');
    card.className = 'lead-card';
    card.style.animationDelay = `${Math.min(index * 30, 300)}ms`;
    card.innerHTML = `
      <div class="card-header">
        <div class="card-name">${escapeHtml(lead.name)}</div>
        <span class="card-badge">${formatCategory(lead.subcategory || lead.category)}</span>
      </div>
      ${lead.address ? `<div class="card-detail"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 10c0 7-9 13-9 13s-9-6-9-13a9 9 0 0 1 18 0z"/><circle cx="12" cy="10" r="3"/></svg><span>${escapeHtml(lead.address)}</span></div>` : ''}
      ${lead.phone ? `<div class="card-detail phone"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07A19.5 19.5 0 0 1 4.69 11.23 19.79 19.79 0 0 1 1.61 2.6 2 2 0 0 1 3.6.42h3a2 2 0 0 1 2 1.72 12.84 12.84 0 0 0 .7 2.81 2 2 0 0 1-.45 2.11L7.91 7.91a16 16 0 0 0 6.29 6.29l.95-.95a2 2 0 0 1 2.11-.45 12.84 12.84 0 0 0 2.81.7A2 2 0 0 1 22 16.92z"/></svg><span>${escapeHtml(lead.phone)}</span></div>` : ''}
      <div class="card-actions">
        <a class="card-link" href="${lead.gMapsUrl}" target="_blank" rel="noopener">Google Maps</a>
        ${lead.phone ? `<button class="btn-copy" onclick="copyContact(event, '${escapeAttr(lead.name)}', '${escapeAttr(lead.phone)}')">📋 Copy</button>` : ''}
        <button class="btn-delete" onclick="deleteSavedLead(event, '${lead.firestoreId}', '${lead.osmId}')">🗑</button>
      </div>
    `;
    list.appendChild(card);
  });
}

window.deleteSavedLead = async function (e, firestoreId, osmId) {
  e.stopPropagation();
  try {
    await deleteDoc(doc(db, 'leads', firestoreId));
    savedLeads = savedLeads.filter(s => s.firestoreId !== firestoreId);
    updateSavedCount();
    renderSavedLeads();
    renderLeads(); // refresh save button states
    showToast('Lead deleted', 'info');
  } catch (err) {
    showToast('Failed to delete', 'error');
  }
};

// ============================================================
//   COPY CONTACT
// ============================================================

window.copyContact = function (e, name, phone) {
  e.stopPropagation();
  const text = `${name}\n${phone}`;
  navigator.clipboard.writeText(text).then(() => {
    showToast('📋 Contact copied to clipboard!', 'success');
  }).catch(() => {
    showToast('Could not copy', 'error');
  });
};

// ============================================================
//   EXPORT CSV
// ============================================================

window.exportCSV = function () {
  const leadsToExport = filteredLeads.length > 0 ? filteredLeads : savedLeads;
  if (leadsToExport.length === 0) {
    showToast('No leads to export', 'error');
    return;
  }

  const headers = ['Name', 'Category', 'Address', 'Phone', 'Hours', 'Google Maps', 'OSM Link'];
  const rows = leadsToExport.map(l => [
    l.name,
    l.subcategory || l.category,
    l.address || '',
    l.phone || '',
    l.hours || '',
    l.gMapsUrl,
    l.osmUrl
  ]);

  const csv = [headers, ...rows]
    .map(row => row.map(v => `"${String(v).replace(/"/g, '""')}"`).join(','))
    .join('\n');

  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `leads-${new Date().toISOString().slice(0,10)}.csv`;
  a.click();
  URL.revokeObjectURL(url);
  showToast('✅ CSV exported!', 'success');
};

// ============================================================
//   EXPORT PDF
// ============================================================

window.exportPDF = function () {
  const leadsToExport = filteredLeads.length > 0 ? filteredLeads : savedLeads;
  if (leadsToExport.length === 0) {
    showToast('No leads to export', 'error');
    return;
  }

  const { jsPDF } = window.jspdf;
  const pdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });

  const pageW = 210;
  const margin = 15;
  let y = margin;

  // Title
  pdf.setFillColor(124, 58, 237);
  pdf.rect(0, 0, pageW, 28, 'F');
  pdf.setTextColor(255, 255, 255);
  pdf.setFontSize(18);
  pdf.setFont('helvetica', 'bold');
  pdf.text('Lead Finder — Businesses Without Websites', margin, 18);

  y = 36;
  pdf.setFontSize(10);
  pdf.setFont('helvetica', 'normal');
  pdf.setTextColor(120, 120, 140);
  pdf.text(`Generated: ${new Date().toLocaleString()}   |   Total Leads: ${leadsToExport.length}`, margin, y);
  y += 10;

  leadsToExport.forEach((lead, i) => {
    if (y > 270) {
      pdf.addPage();
      y = margin;
    }

    // Card background
    pdf.setFillColor(22, 22, 42);
    pdf.roundedRect(margin, y, pageW - margin * 2, 38, 3, 3, 'F');

    // Number badge
    pdf.setFillColor(124, 58, 237);
    pdf.circle(margin + 6, y + 6, 5, 'F');
    pdf.setTextColor(255, 255, 255);
    pdf.setFontSize(8);
    pdf.setFont('helvetica', 'bold');
    pdf.text(String(i + 1), margin + 4.5, y + 8.5);

    // Name
    pdf.setTextColor(241, 245, 249);
    pdf.setFontSize(11);
    pdf.setFont('helvetica', 'bold');
    pdf.text(truncate(lead.name, 50), margin + 14, y + 8);

    // Category
    pdf.setFillColor(124, 58, 237, 0.3);
    pdf.setTextColor(167, 139, 250);
    pdf.setFontSize(8);
    pdf.setFont('helvetica', 'normal');
    pdf.text(formatCategory(lead.subcategory || lead.category), margin + 14, y + 14);

    // Address
    pdf.setTextColor(148, 163, 184);
    pdf.setFontSize(8.5);
    if (lead.address) {
      pdf.text(`📍 ${truncate(lead.address, 60)}`, margin + 14, y + 21);
    }

    // Phone
    if (lead.phone) {
      pdf.setTextColor(34, 211, 238);
      pdf.text(`📞 ${lead.phone}`, margin + 14, y + 28);
    } else {
      pdf.setTextColor(100, 100, 120);
      pdf.text('No phone listed', margin + 14, y + 28);
    }

    // Google Maps link (right side)
    pdf.setTextColor(124, 58, 237);
    pdf.setFontSize(7.5);
    pdf.textWithLink('View on Google Maps →', pageW - margin - 35, y + 8, { url: lead.gMapsUrl });

    y += 44;
  });

  pdf.save(`leads-${new Date().toISOString().slice(0,10)}.pdf`);
  showToast('✅ PDF exported!', 'success');
};

// ============================================================
//   TABS
// ============================================================

window.switchTab = function (tab) {
  document.getElementById('panel-results').classList.toggle('hidden', tab !== 'results');
  document.getElementById('panel-saved').classList.toggle('hidden', tab !== 'saved');
  document.getElementById('tab-results').classList.toggle('active', tab === 'results');
  document.getElementById('tab-saved').classList.toggle('active', tab === 'saved');
};

// ============================================================
//   HELPERS
// ============================================================

function updateStats() {
  document.getElementById('resultCount').textContent = allLeads.length;
}

function updateSavedCount() {
  document.getElementById('savedCount').textContent = savedLeads.length;
}

function showLoading(visible) {
  document.getElementById('loadingOverlay').classList.toggle('hidden', !visible);
}

let toastTimer;
window.showToast = function (msg, type = 'info') {
  const toast = document.getElementById('toast');
  toast.textContent = msg;
  toast.className = `toast ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.add('hidden'), 3000);
};

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function escapeAttr(str) {
  if (!str) return '';
  return String(str).replace(/'/g, "\\'").replace(/"/g, '&quot;');
}

function truncate(str, max) {
  if (!str) return '';
  return str.length > max ? str.slice(0, max - 1) + '…' : str;
}

// ============================================================
//   BOOT
// ============================================================

document.addEventListener('DOMContentLoaded', () => {
  initMap();
  loadSavedLeads();
});
