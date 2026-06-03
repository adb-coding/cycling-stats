/**
 * VeloPulse Main Controller (app.js)
 * Coordinates data parsing, physics-based power estimation, leafet maps, sync charts, and segment analysis.
 */

import { DB } from './db.js';
import { GPXParser } from './gpx-parser.js';
import { PowerEstimator } from './power-estimator.js';
import { SegmentMatcher } from './segment-matcher.js';

// Global SPA state
const State = {
    settings: null,
    activities: [],
    segments: [],
    currentActivity: null,
    currentSegment: null,
    map: null,
    mapRouteLine: null,
    mapSegmentHighlightLine: null,
    mapHoverMarker: null,
    charts: [],
    segmentBuilderStartIdx: 0,
    segmentBuilderEndIdx: 0,
    lastHoverIndex: -1,
    // Segment comparison view state
    segMap: null,
    segTraversals: [],
    segMarkers: { A: null, B: null },
    segCharts: [],
    // Activity-detail overlay + zone charts
    overlayChart: null,
    zoneCharts: [],
    overlayMetrics: { elevation: true, speed: true, power: false, hr: false },
    climbProfileChart: null,
    climbMarker: null,
    // Activity-detail: map highlight layer + per-point classification for hover-to-map
    mapMaskLayer: null,
    cls: null
};

// Initialize the application
document.addEventListener('DOMContentLoaded', async () => {
    if (DB.init) await DB.init();
    initApp();
});

function initApp() {
    // Load database state
    State.settings = DB.getSettings();
    State.activities = DB.getActivities();
    State.segments = DB.getSegments();

    // Set up navigation
    setupNavigation();

    // Set up settings panel values
    setupSettingsPanel();

    // Set up upload listener
    setupGPXUpload();

    // Set up Dashboard event listeners for filtering stats
    const dashSport = document.getElementById('dash-filter-sport');
    const dashDate = document.getElementById('dash-filter-date');
    if (dashSport) dashSport.onchange = renderDashboard;
    if (dashDate) dashDate.onchange = renderDashboard;

    // Set up Activities event listeners for filtering list
    const actSport = document.getElementById('act-filter-sport');
    const actTime = document.getElementById('act-filter-time-of-day');
    const actDur = document.getElementById('act-filter-duration');
    const actDate = document.getElementById('act-filter-date');
    const actSort = document.getElementById('act-sort-activities');
    if (actSport) actSport.onchange = renderActivitiesList;
    if (actTime) actTime.onchange = renderActivitiesList;
    if (actDur) actDur.onchange = renderActivitiesList;
    if (actDate) actDate.onchange = renderActivitiesList;
    if (actSort) actSort.onchange = renderActivitiesList;

    // Render Dashboard
    renderDashboard();

    // Set active tab
    switchTab('dashboard');
}

// ==========================================
// SPA NAVIGATION & TABS
// ==========================================
function setupNavigation() {
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.addEventListener('click', (e) => {
            e.preventDefault();
            const tabId = item.getAttribute('data-tab');
            switchTab(tabId);
        });
    });

    // Logo click goes to dashboard
    document.querySelector('.logo-container').addEventListener('click', () => {
        switchTab('dashboard');
    });

    // Detail Back buttons
    document.getElementById('btn-back-to-dashboard').addEventListener('click', () => {
        switchTab('dashboard');
    });
    document.getElementById('btn-back-to-segments').addEventListener('click', () => {
        switchTab('segments');
    });
}

function switchTab(tabId) {
    // Hide all views
    const views = document.querySelectorAll('.view-section');
    views.forEach(view => {
        view.classList.remove('active');
    });

    // Deactivate all nav items
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(item => {
        item.classList.remove('active');
    });

    // Show selected view
    const targetView = document.getElementById(`${tabId}-view`);
    if (targetView) {
        targetView.classList.add('active');
    }

    // Activate selected nav item
    const activeNav = document.querySelector(`.nav-item[data-tab="${tabId}"]`);
    if (activeNav) {
        activeNav.classList.add('active');
    }

    // Scroll to top
    window.scrollTo({ top: 0, behavior: 'smooth' });

    // Handle view-specific renders
    if (tabId === 'dashboard') {
        renderDashboard();
    } else if (tabId === 'activities') {
        renderActivitiesList();
    } else if (tabId === 'segments') {
        renderSegmentsTab();
    }
}

// ==========================================
// DASHBOARD VIEW
// ==========================================
function renderDashboard() {
    // Retrieve Dashboard filters
    const filterSport = document.getElementById('dash-filter-sport') ? document.getElementById('dash-filter-sport').value : 'all';
    const filterDate = document.getElementById('dash-filter-date') ? document.getElementById('dash-filter-date').value : 'all';

    let filtered = [...State.activities];

    // Filter Sport
    if (filterSport !== 'all') {
        filtered = filtered.filter(act => act.sport === filterSport);
    }

    // Filter Date Range (Relative & Years 2025/2026)
    if (filterDate !== 'all') {
        const now = new Date();
        filtered = filtered.filter(act => {
            const actDate = new Date(act.date);
            if (filterDate === 'week') {
                const diffDays = Math.ceil(Math.abs(now - actDate) / (1000 * 60 * 60 * 24));
                return diffDays <= 7;
            }
            if (filterDate === 'month') {
                const diffDays = Math.ceil(Math.abs(now - actDate) / (1000 * 60 * 60 * 24));
                return diffDays <= 30;
            }
            if (filterDate === '2026') {
                return actDate.getFullYear() === 2026;
            }
            if (filterDate === '2025') {
                return actDate.getFullYear() === 2025;
            }
            return true;
        });
    }

    // 1. Calculate Filtered Aggregate Stats
    const totalCount = filtered.length;
    let totalDistM = 0;
    let totalElevationM = 0;
    let totalDurationS = 0;
    let totalCalories = 0;

    filtered.forEach(act => {
        totalDistM += act.distance;
        totalElevationM += act.elevationGain;
        totalDurationS += act.duration;
        totalCalories += act.energy || 0;
    });

    // Format metrics
    document.getElementById('stat-total-count').textContent = totalCount;
    document.getElementById('stat-total-dist').textContent = (totalDistM / 1000).toFixed(1) + ' km';
    document.getElementById('stat-total-elev').textContent = Math.round(totalElevationM) + ' m';
    document.getElementById('stat-total-time').textContent = formatDuration(totalDurationS);
    document.getElementById('stat-total-cal').textContent = totalCalories + ' kcal';

    // 2. Render Feed / Recents using filtered activities
    const feedContainer = document.getElementById('recent-activities-feed');
    feedContainer.innerHTML = '';

    if (filtered.length === 0) {
        feedContainer.innerHTML = `
            <div class="empty-state-card glass">
                <svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path stroke-linecap="round" stroke-linejoin="round" stroke-width="1.5" d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" />
                </svg>
                <h3>No matching activities found</h3>
                <p>Upload a GPX file or adjust your dashboard sport/year filters above!</p>
            </div>
        `;
        return;
    }

    // Display top 5 of filtered activities
    filtered.slice(0, 5).forEach(act => {
        const actCard = createActivityCard(act);
        feedContainer.appendChild(actCard);
    });
}

function createActivityCard(act) {
    const card = document.createElement('div');
    card.className = 'activity-card glass hover-lift';
    card.setAttribute('data-id', act.id);

    const dateStr = new Date(act.date).toLocaleDateString(undefined, { 
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    const isRunning = act.sport === 'running';
    const sportIcon = isRunning ? '🏃' : '🚴';

    // Format metrics
    const distKm = (act.distance / 1000).toFixed(2);
    const timeStr = formatDuration(act.duration);
    const elevGain = Math.round(act.elevationGain);
    const avgSpd = isRunning 
        ? formatPace(act.avgSpeed) 
        : (act.avgSpeed * 3.6).toFixed(1) + ' km/h';
    
    const powerStr = act.avgPower > 0 ? `${act.avgPower} W` : '--';

    card.innerHTML = `
        <div class="act-card-header">
            <span class="sport-badge">${sportIcon} ${act.sport.toUpperCase()}</span>
            <span class="act-card-date">${dateStr}</span>
        </div>
        <div class="act-card-body">
            <div class="act-card-meta">
                <h3 class="act-card-title">${act.name}</h3>
                <div class="act-card-grid">
                    <div class="act-card-stat">
                        <span class="stat-lbl">Distance</span>
                        <span class="stat-val">${distKm} km</span>
                    </div>
                    <div class="act-card-stat">
                        <span class="stat-lbl">Moving Time</span>
                        <span class="stat-val">${timeStr}</span>
                    </div>
                    <div class="act-card-stat">
                        <span class="stat-lbl">Elev Gain</span>
                        <span class="stat-val">${elevGain} m</span>
                    </div>
                    <div class="act-card-stat">
                        <span class="stat-lbl">Avg ${isRunning ? 'Pace' : 'Speed'}</span>
                        <span class="stat-val">${avgSpd}</span>
                    </div>
                    <div class="act-card-stat">
                        <span class="stat-lbl">Est. Avg Power</span>
                        <span class="stat-val power-highlight">${powerStr}</span>
                    </div>
                </div>
            </div>
            <div class="act-card-thumbnail">
                <canvas class="route-thumbnail-canvas" width="160" height="120"></canvas>
            </div>
        </div>
        <div class="act-card-footer">
            <button class="btn btn-primary btn-sm btn-view-detail" data-id="${act.id}">View Analysis</button>
            <button class="btn btn-danger btn-sm btn-delete-activity" data-id="${act.id}">Delete</button>
        </div>
    `;

    // Click handlers
    card.querySelector('.btn-view-detail').addEventListener('click', (e) => {
        e.stopPropagation();
        viewActivityDetails(act.id);
    });
    
    card.addEventListener('click', () => {
        viewActivityDetails(act.id);
    });

    card.querySelector('.btn-delete-activity').addEventListener('click', (e) => {
        e.stopPropagation();
        if (confirm(`Are you sure you want to delete "${act.name}"?`)) {
            DB.deleteActivity(act.id);
            State.activities = DB.getActivities();
            renderDashboard();
            renderActivitiesList();
        }
    });

    // Draw route thumbnail
    setTimeout(() => {
        const canvas = card.querySelector('.route-thumbnail-canvas');
        if (canvas) {
            drawRouteThumbnail(canvas, act.points);
        }
    }, 50);

    return card;
}

// Canvas Thumbnail Route Drawer
function drawRouteThumbnail(canvas, points) {
    if (!points || points.length < 2) return;
    const ctx = canvas.getContext('2d');
    const width = canvas.width;
    const height = canvas.height;

    // Find bounding box
    let minLat = Infinity, maxLat = -Infinity;
    let minLon = Infinity, maxLon = -Infinity;

    points.forEach(pt => {
        if (pt.lat < minLat) minLat = pt.lat;
        if (pt.lat > maxLat) maxLat = pt.lat;
        if (pt.lon < minLon) minLon = pt.lon;
        if (pt.lon > maxLon) maxLon = pt.lon;
    });

    const latSpan = maxLat - minLat;
    const lonSpan = maxLon - minLon;
    const maxSpan = Math.max(latSpan, lonSpan);

    // Padding (15px)
    const pad = 15;
    const innerW = width - 2 * pad;
    const innerH = height - 2 * pad;

    // Maintain aspect ratio
    let scaleX = innerW / lonSpan;
    let scaleY = innerH / latSpan;

    // Use minimum scale to keep aspect ratio
    const scale = Math.min(scaleX, scaleY);
    
    // Centers
    const centerLon = minLon + lonSpan / 2;
    const centerLat = minLat + latSpan / 2;

    const mapPoint = (pt) => {
        // Longitude maps to X, Latitude maps to Y (inverted)
        const x = width / 2 + (pt.lon - centerLon) * scale;
        const y = height / 2 - (pt.lat - centerLat) * scale;
        return { x, y };
    };

    // Draw background grid lines subtle style
    ctx.clearRect(0, 0, width, height);
    
    // Draw route
    ctx.strokeStyle = '#FC6100'; // Strava Orange
    ctx.lineWidth = 3.5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    
    // Glow effect
    ctx.shadowColor = 'rgba(252, 97, 0, 0.4)';
    ctx.shadowBlur = 4;

    ctx.beginPath();
    const start = mapPoint(points[0]);
    ctx.moveTo(start.x, start.y);

    for (let i = 1; i < points.length; i++) {
        const p = mapPoint(points[i]);
        ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();

    // Reset shadow
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;

    // Draw start/end dots
    ctx.fillStyle = '#10B981'; // Green start
    ctx.beginPath();
    ctx.arc(start.x, start.y, 4.5, 0, 2 * Math.PI);
    ctx.fill();

    const end = mapPoint(points[points.length - 1]);
    ctx.fillStyle = '#EF4444'; // Red end
    ctx.beginPath();
    ctx.arc(end.x, end.y, 4.5, 0, 2 * Math.PI);
    ctx.fill();
}

// ==========================================
// GPX FILE UPLOAD
// ==========================================
function setupGPXUpload() {
    const dropzone = document.getElementById('upload-dropzone');
    const fileInput = document.getElementById('gpx-file-input');

    dropzone.addEventListener('click', () => {
        fileInput.click();
    });

    dropzone.addEventListener('dragover', (e) => {
        e.preventDefault();
        dropzone.classList.add('dragover');
    });

    dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('dragover');
    });

    dropzone.addEventListener('drop', (e) => {
        e.preventDefault();
        dropzone.classList.remove('dragover');
        if (e.dataTransfer.files.length > 0) {
            handleUploadedFiles(e.dataTransfer.files);
        }
    });

    fileInput.addEventListener('change', () => {
        if (fileInput.files.length > 0) {
            handleUploadedFiles(fileInput.files);
        }
    });
}

function handleUploadedFiles(files) {
    const loadingOverlay = document.getElementById('loading-overlay');
    loadingOverlay.classList.remove('hidden');

    let processedCount = 0;
    let errorCount = 0;

    Array.from(files).forEach((file, index) => {
        if (!file.name.endsWith('.gpx') && !file.name.endsWith('.xml')) {
            alert(`File "${file.name}" is not a valid GPX file.`);
            processedCount++;
            checkCompletion();
            return;
        }

        const reader = new FileReader();
        reader.onload = (e) => {
            try {
                const gpxText = e.target.result;
                
                // 1. Parse raw GPX
                const baseActivity = GPXParser.parse(gpxText);
                
                // 2. Perform Physics Power Estimation + Filtering
                const powerResults = PowerEstimator.processPointsAndEstimatePower(
                    baseActivity.points, 
                    State.settings, 
                    baseActivity.sport
                );

                // Update activity object with processed results
                baseActivity.points = powerResults.points;
                baseActivity.avgPower = powerResults.avgPower;
                baseActivity.maxPower = powerResults.maxPower;
                baseActivity.energy = powerResults.energy;

                // 3. Save to database
                DB.saveActivity(baseActivity);
                processedCount++;
            } catch (err) {
                console.error(`Failed to parse file ${file.name}:`, err);
                errorCount++;
                processedCount++;
            }
            checkCompletion();
        };

        reader.readAsText(file);
    });

    function checkCompletion() {
        if (processedCount === files.length) {
            State.activities = DB.getActivities();
            loadingOverlay.classList.add('hidden');
            
            if (errorCount > 0) {
                alert(`Processed ${processedCount - errorCount} files successfully. ${errorCount} files failed to parse.`);
            }
            
            renderDashboard();
            renderActivitiesList();
        }
    }
}

// ==========================================
// ACTIVITIES TAB LIST
// ==========================================
function renderActivitiesList() {
    const listContainer = document.getElementById('activities-feed-list');
    listContainer.innerHTML = '';

    // Retrieve Activities tab filters
    const filterSport = document.getElementById('act-filter-sport') ? document.getElementById('act-filter-sport').value : 'all';
    const filterTime = document.getElementById('act-filter-time-of-day') ? document.getElementById('act-filter-time-of-day').value : 'all';
    const filterDur = document.getElementById('act-filter-duration') ? document.getElementById('act-filter-duration').value : 'all';
    const filterDt = document.getElementById('act-filter-date') ? document.getElementById('act-filter-date').value : 'all';
    const sortBy = document.getElementById('act-sort-activities') ? document.getElementById('act-sort-activities').value : 'date-desc';

    let filtered = [...State.activities];

    // Filter Sport
    if (filterSport !== 'all') {
        filtered = filtered.filter(act => act.sport === filterSport);
    }

    // Filter Time of Day
    if (filterTime !== 'all') {
        filtered = filtered.filter(act => {
            const hours = new Date(act.date).getHours();
            if (filterTime === 'morning') return hours >= 5 && hours < 11;
            if (filterTime === 'midday') return hours >= 11 && hours < 14;
            if (filterTime === 'afternoon') return hours >= 14 && hours < 17;
            if (filterTime === 'evening') return hours >= 17 && hours < 21;
            if (filterTime === 'night') return hours >= 21 || hours < 5;
            return true;
        });
    }

    // Filter Duration
    if (filterDur !== 'all') {
        filtered = filtered.filter(act => {
            const mins = act.duration / 60;
            if (filterDur === 'short') return mins < 30;
            if (filterDur === 'medium') return mins >= 30 && mins <= 60;
            if (filterDur === 'long') return mins > 60 && mins <= 120;
            if (filterDur === 'epic') return mins > 120;
            return true;
        });
    }

    // Filter Date Range (Relative & Years 2025/2026)
    if (filterDt !== 'all') {
        const now = new Date();
        filtered = filtered.filter(act => {
            const actDate = new Date(act.date);
            if (filterDt === 'week') {
                const diffDays = Math.ceil(Math.abs(now - actDate) / (1000 * 60 * 60 * 24));
                return diffDays <= 7;
            }
            if (filterDt === 'month') {
                const diffDays = Math.ceil(Math.abs(now - actDate) / (1000 * 60 * 60 * 24));
                return diffDays <= 30;
            }
            if (filterDt === '2026') {
                return actDate.getFullYear() === 2026;
            }
            if (filterDt === '2025') {
                return actDate.getFullYear() === 2025;
            }
            return true;
        });
    }

    // Sort
    filtered.sort((a, b) => {
        if (sortBy === 'date-desc') return new Date(b.date) - new Date(a.date);
        if (sortBy === 'date-asc') return new Date(a.date) - new Date(b.date);
        if (sortBy === 'dist-desc') return b.distance - a.distance;
        if (sortBy === 'elev-desc') return b.elevationGain - a.elevationGain;
        if (sortBy === 'time-desc') return b.duration - a.duration;
        return 0;
    });

    // Listeners are bound globally once at initApp

    if (filtered.length === 0) {
        listContainer.innerHTML = `
            <div class="empty-state-card glass" style="grid-column: 1 / -1;">
                <h3>No matching activities found</h3>
            </div>
        `;
        return;
    }

    filtered.forEach(act => {
        const card = createActivityCard(act);
        listContainer.appendChild(card);
    });
}

// ==========================================
// ACTIVITY DETAIL VIEW (IN-DEPTH ANALYSIS)
// ==========================================
function viewActivityDetails(id) {
    const activity = DB.getActivity(id);
    if (!activity) return;

    State.currentActivity = activity;
    switchTab('activity-detail');

    // Render title and stats
    const titleH1 = document.getElementById('detail-act-title');
    const titleInput = document.getElementById('detail-act-title-input');
    const editBtn = document.getElementById('btn-edit-act-title');
    
    titleH1.textContent = activity.name;
    titleInput.value = activity.name;
    
    // Toggle edit mode function
    const enterEditMode = () => {
        titleH1.classList.add('hidden');
        editBtn.classList.add('hidden');
        titleInput.classList.remove('hidden');
        titleInput.focus();
        titleInput.select();
    };

    const exitEditMode = (save = true) => {
        titleInput.classList.add('hidden');
        titleH1.classList.remove('hidden');
        editBtn.classList.remove('hidden');

        if (save) {
            const newName = titleInput.value.trim();
            if (newName && newName !== activity.name) {
                activity.name = newName;
                titleH1.textContent = newName;
                DB.saveActivity(activity);
                State.activities = DB.getActivities();
                
                // Refresh dashboard feed in background
                renderDashboard();
            }
        } else {
            // Revert value
            titleInput.value = activity.name;
        }
    };

    // Bind event listeners
    titleH1.onclick = enterEditMode;
    editBtn.onclick = enterEditMode;

    titleInput.onblur = () => exitEditMode(true);
    titleInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
            exitEditMode(true);
        } else if (e.key === 'Escape') {
            exitEditMode(false);
        }
    };
    
    document.getElementById('detail-act-sport-badge').textContent = `🚴 ${activity.sport.toUpperCase()}`;
    document.getElementById('detail-act-date').textContent = new Date(activity.date).toLocaleDateString(undefined, { 
        weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit'
    });

    // Populate stat labels
    const isRunning = activity.sport === 'running';
    document.getElementById('detail-stat-dist').textContent = (activity.distance / 1000).toFixed(2) + ' km';
    document.getElementById('detail-stat-time').textContent = formatDuration(activity.duration);
    document.getElementById('detail-stat-elev').textContent = Math.round(activity.elevationGain) + ' m';
    document.getElementById('detail-stat-avg-speed').textContent = isRunning ? formatPace(activity.avgSpeed) : (activity.avgSpeed * 3.6).toFixed(1) + ' km/h';
    document.getElementById('detail-lbl-avg-speed').textContent = isRunning ? 'Avg Pace' : 'Avg Speed';
    
    document.getElementById('detail-stat-max-speed').textContent = isRunning ? formatPace(activity.maxSpeed) : (activity.maxSpeed * 3.6).toFixed(1) + ' km/h';
    document.getElementById('detail-lbl-max-speed').textContent = isRunning ? 'Max Pace' : 'Max Speed';

    document.getElementById('detail-stat-avg-power').textContent = activity.avgPower > 0 ? `${activity.avgPower} W` : '--';
    document.getElementById('detail-stat-max-power').textContent = activity.maxPower > 0 ? `${activity.maxPower} W` : '--';
    document.getElementById('detail-stat-energy').textContent = (activity.energy || 0) + ' kJ';

    // Set up Leaflet Map
    initDetailMap(activity);

    // Set up synchronized charts
    initDetailCharts(activity);

    // Build splits table
    renderSplitsTable(activity);

    // Build segments matching table
    renderActivitySegmentsTable(activity);

    // Set up Segment Builder Sliders
    setupSegmentBuilder(activity);
}

// Leaflet Map Initialization
function initDetailMap(activity) {
    const points = activity.points;
    if (!points || points.length === 0) return;

    const mapContainer = document.getElementById('detail-map');
    
    // Clear Leaflet map if already initialized
    if (State.map) {
        State.map.remove();
        State.map = null;
    }

    // Initialize Map on start coordinate
    State.map = L.map(mapContainer, {
        zoomControl: true,
        scrollWheelZoom: true
    }).setView([points[0].lat, points[0].lon], 14);

    // Load CartoDB Dark Matter tile layer for an extremely premium dark aesthetic
    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
        subdomains: 'abcd',
        maxZoom: 20
    }).addTo(State.map);

    // Map the coordinates
    const latLons = points.map(pt => [pt.lat, pt.lon]);

    // Draw beautiful glowing route line
    State.mapRouteLine = L.polyline(latLons, {
        color: '#FC6100', // Strava Orange
        weight: 5,
        opacity: 0.95,
        lineCap: 'round',
        lineJoin: 'round',
        className: 'route-line-glow'
    }).addTo(State.map);

    // Fit map bounds to show entire route
    State.map.fitBounds(State.mapRouteLine.getBounds(), { padding: [30, 30] });

    // Custom Icons for Start and End Markers
    const startIcon = L.divIcon({
        className: 'custom-map-marker marker-start',
        html: '<div class="marker-dot-start"></div>',
        iconSize: [12, 12]
    });
    
    const endIcon = L.divIcon({
        className: 'custom-map-marker marker-end',
        html: '<div class="marker-dot-end"></div>',
        iconSize: [12, 12]
    });

    L.marker([points[0].lat, points[0].lon], { icon: startIcon }).addTo(State.map).bindPopup('Start Point');
    L.marker([points[points.length - 1].lat, points[points.length - 1].lon], { icon: endIcon }).addTo(State.map).bindPopup('End Point');

    // Hover dot indicator: tracks user hovering on charts
    const hoverIcon = L.divIcon({
        className: 'custom-map-marker marker-hover',
        html: '<div class="marker-dot-hover"></div>',
        iconSize: [14, 14]
    });

    State.mapHoverMarker = L.marker([points[0].lat, points[0].lon], { icon: hoverIcon, zIndexOffset: 1000 });

    // Listen to mouse movement over the route line to sync hover details
    State.mapRouteLine.on('mousemove', (e) => {
        const closestIndex = findClosestTrackpoint(e.latlng, points);
        if (closestIndex !== -1) {
            syncFromMapHover(closestIndex);
        }
    });

    State.mapRouteLine.on('click', (e) => {
        const closestIndex = findClosestTrackpoint(e.latlng, points);
        if (closestIndex !== -1) {
            syncFromMapHover(closestIndex);
        }
    });

    // Snap to closest point on the route when hovering anywhere on the map within 300 meters
    const calculateDistance = (lat1, lon1, lat2, lon2) => {
        const R = 6371e3; // meters
        const phi1 = lat1 * Math.PI / 180;
        const phi2 = lat2 * Math.PI / 180;
        const deltaPhi = (lat2 - lat1) * Math.PI / 180;
        const deltaLambda = (lon2 - lon1) * Math.PI / 180;
        const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
                  Math.cos(phi1) * Math.cos(phi2) *
                  Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
        return R * c;
    };

    State.map.on('mousemove', (e) => {
        if (!points || points.length === 0) return;
        const closestIndex = findClosestTrackpoint(e.latlng, points);
        if (closestIndex !== -1) {
            const pt = points[closestIndex];
            const dist = calculateDistance(e.latlng.lat, e.latlng.lng, pt.lat, pt.lon);
            if (dist < 300) {
                syncFromMapHover(closestIndex);
            }
        }
    });

    State.map.on('mouseout', () => {
        clearChartHovers();
    });

    // Invalidate Leaflet map size asynchronously to handle container visual transition safely
    setTimeout(() => {
        if (State.map) {
            State.map.invalidateSize();
        }
    }, 50);
}

// Chart.js Synchronized Multi-Charts
function initDetailCharts(activity) {
    const points = activity.points;
    const labels = points.map(p => (p.accumDist / 1000).toFixed(2)); // x-axis is Distance in km
    
    const elevations = points.map(p => Math.round(p.ele));
    const speeds = points.map(p => {
        if (activity.sport === 'running') {
            // Running: speed in m/s is hard to read, let's represent as minutes per km
            // e.g. speed = 3.33 m/s -> pace = 300 s/km = 5:00 min/km
            if (p.speed <= 0.5) return 0;
            return Math.round(1000 / p.speed); // seconds per km
        } else {
            return Number((p.speed * 3.6).toFixed(1)); // km/h
        }
    });
    const powers = points.map(p => p.power);
    const heartRates = points.map(p => (p.hr != null ? p.hr : null));
    const hasHR = activity.hasHeartRate && heartRates.some(v => v != null);

    // Destroy existing charts to reload
    State.charts.forEach(c => c.destroy());
    State.charts = [];

    // Helper to generate gradients
    const getGradient = (canvasId, colorStart, colorEnd) => {
        const ctx = document.getElementById(canvasId).getContext('2d');
        const grad = ctx.createLinearGradient(0, 0, 0, 200);
        grad.addColorStop(0, colorStart);
        grad.addColorStop(1, colorEnd);
        return grad;
    };

    const speedGradient = getGradient('chart-speed', 'rgba(14, 165, 233, 0.45)', 'rgba(14, 165, 233, 0.02)');
    const elevGradient = getGradient('chart-elevation', 'rgba(252, 97, 0, 0.45)', 'rgba(252, 97, 0, 0.02)');
    const powerGradient = getGradient('chart-power', 'rgba(168, 85, 247, 0.45)', 'rgba(168, 85, 247, 0.02)');

    // Shared chart options
    const sharedOptions = {
        responsive: true,
        maintainAspectRatio: false,
        interaction: {
            mode: 'index',
            intersect: false
        },
        plugins: {
            legend: { display: false },
            tooltip: {
                enabled: true,
                external: function(context) {
                    // Tooltip data tells us the index! Use this to sync charts and map
                    const index = context.tooltip.dataPoints ? context.tooltip.dataPoints[0].dataIndex : -1;
                    if (index !== -1) {
                        syncChartsHover(index);
                    }
                }
            }
        },
        scales: {
            x: {
                grid: { color: 'rgba(255, 255, 255, 0.05)' },
                ticks: { color: '#9CA3AF', maxTicksLimit: 12 },
                title: { display: true, text: 'Distance (km)', color: '#9CA3AF' }
            },
            y: {
                grid: { color: 'rgba(255, 255, 255, 0.05)' },
                ticks: { color: '#9CA3AF' }
            }
        }
    };

    // 1. ELEVATION CHART
    const elevChart = new Chart(document.getElementById('chart-elevation').getContext('2d'), {
        type: 'line',
        data: {
            labels,
            datasets: [{
                data: elevations,
                borderColor: '#FC6100',
                borderWidth: 2,
                fill: true,
                backgroundColor: elevGradient,
                pointRadius: 0,
                pointHoverRadius: 5,
                tension: 0.1
            }]
        },
        options: {
            ...sharedOptions,
            scales: {
                ...sharedOptions.scales,
                y: {
                    ...sharedOptions.scales.y,
                    title: { display: true, text: 'Elevation (m)', color: '#9CA3AF' }
                }
            }
        }
    });

    // 2. SPEED CHART
    const speedChart = new Chart(document.getElementById('chart-speed').getContext('2d'), {
        type: 'line',
        data: {
            labels,
            datasets: [{
                data: speeds,
                borderColor: '#0EA5E9',
                borderWidth: 2,
                fill: true,
                backgroundColor: speedGradient,
                pointRadius: 0,
                pointHoverRadius: 5,
                tension: 0.1
            }]
        },
        options: {
            ...sharedOptions,
            plugins: {
                ...sharedOptions.plugins,
                tooltip: {
                    ...sharedOptions.plugins.tooltip,
                    callbacks: {
                        label: function(context) {
                            const val = context.raw;
                            if (activity.sport === 'running') {
                                return `Pace: ${formatSecondsToPace(val)} /km`;
                            }
                            return `Speed: ${val} km/h`;
                        }
                    }
                }
            },
            scales: {
                ...sharedOptions.scales,
                y: {
                    ...sharedOptions.scales.y,
                    title: { display: true, text: activity.sport === 'running' ? 'Pace (min/km)' : 'Speed (km/h)', color: '#9CA3AF' },
                    ticks: {
                        color: '#9CA3AF',
                        callback: function(value) {
                            if (activity.sport === 'running') {
                                return formatSecondsToPace(value);
                            }
                            return value;
                        }
                    },
                    // For running, lower pace value means faster speed, but let's just keep standard scale for simplicity
                }
            }
        }
    });

    // 3. POWER CHART
    const powerChart = new Chart(document.getElementById('chart-power').getContext('2d'), {
        type: 'line',
        data: {
            labels,
            datasets: [{
                data: powers,
                borderColor: '#A855F7',
                borderWidth: 2,
                fill: true,
                backgroundColor: powerGradient,
                pointRadius: 0,
                pointHoverRadius: 5,
                tension: 0.1
            }]
        },
        options: {
            ...sharedOptions,
            scales: {
                ...sharedOptions.scales,
                y: {
                    ...sharedOptions.scales.y,
                    title: { display: true, text: 'Estimated Power (W)', color: '#9CA3AF' }
                }
            }
        }
    });

    State.charts = [elevChart, speedChart, powerChart];

    // 4. HEART RATE CHART (only when the metric is present in the GPX)
    const hrCard = document.getElementById('chart-card-hr');
    if (hasHR) {
        hrCard.style.display = '';
        const hrGradient = getGradient('chart-hr', 'rgba(239, 68, 68, 0.45)', 'rgba(239, 68, 68, 0.02)');
        const hrChart = new Chart(document.getElementById('chart-hr').getContext('2d'), {
            type: 'line',
            data: {
                labels,
                datasets: [{
                    data: heartRates,
                    borderColor: '#EF4444',
                    borderWidth: 2,
                    fill: true,
                    backgroundColor: hrGradient,
                    pointRadius: 0,
                    pointHoverRadius: 5,
                    spanGaps: true,
                    tension: 0.1
                }]
            },
            options: {
                ...sharedOptions,
                scales: {
                    ...sharedOptions.scales,
                    y: {
                        ...sharedOptions.scales.y,
                        title: { display: true, text: 'Heart Rate (bpm)', color: '#9CA3AF' }
                    }
                }
            }
        });
        State.charts.push(hrChart);
    } else {
        hrCard.style.display = 'none';
    }

    // 5. Multi-metric overlay chart + time-in-zone charts + terrain split
    computeActivityClassification(activity);
    initOverlayChart(activity, { labels, elevations, speeds, powers, heartRates, hasHR });
    renderZoneCharts(activity);
    renderTerrainBreakdown(activity);
}

// Per-point terrain + zone classification, so hovering a row/bar can light up the map.
function zoneIndexOf(value, zones) {
    if (value == null || isNaN(value)) return -1;
    for (let z = 0; z < zones.length; z++) {
        if (value >= zones[z].min && value < zones[z].max) return z;
    }
    return -1;
}

function computeActivityClassification(activity) {
    const points = activity.points;
    const ftp = (State.settings && State.settings.ftp) || 220;
    const pZones = powerZoneModel(ftp);
    const sZones = speedZoneModel(activity.sport);
    const t = 0.03; // 3% terrain threshold

    const terrain = new Array(points.length);
    const powerZone = new Array(points.length);
    const speedZone = new Array(points.length);

    for (let i = 0; i < points.length; i++) {
        const slope = points[i].slope || 0;
        terrain[i] = slope > t ? 'climb' : (slope < -t ? 'descent' : 'flat');
        powerZone[i] = zoneIndexOf(points[i].power, pZones);
        speedZone[i] = zoneIndexOf((points[i].speed || 0) * 3.6, sZones);
    }

    State.cls = { terrain, powerZone, speedZone, pZones, sZones };
}

// ==========================================
// TERRAIN BREAKDOWN (flat / climb / descent)
// ==========================================
const TERRAIN_META = {
    climb:   { label: 'Climb',   color: '#fc0800' },
    flat:    { label: 'Flat',    color: '#6B7280' },
    descent: { label: 'Descent', color: '#0EA5E9' }
};

function computeTerrain(points, thresholdPct = 3) {
    const t = thresholdPct / 100; // fraction
    const acc = {
        climb:   { dist: 0, time: 0 },
        flat:    { dist: 0, time: 0 },
        descent: { dist: 0, time: 0 }
    };
    for (let i = 1; i < points.length; i++) {
        const d = points[i].accumDist - points[i - 1].accumDist;
        const dt = points[i].timeDiff || 0;
        if (d <= 0) continue;
        const slope = points[i].slope || 0;
        const key = slope > t ? 'climb' : (slope < -t ? 'descent' : 'flat');
        acc[key].dist += d;
        acc[key].time += dt;
    }
    return acc;
}

function renderTerrainBreakdown(activity) {
    const acc = computeTerrain(activity.points);
    const totalDist = acc.climb.dist + acc.flat.dist + acc.descent.dist || 1;

    const bar = document.getElementById('terrain-bar');
    const rows = document.getElementById('terrain-rows');
    if (!bar || !rows) return;

    const order = ['climb', 'flat', 'descent'];

    bar.innerHTML = order.map(k => {
        const pct = (acc[k].dist / totalDist) * 100;
        return `<span class="terrain-bar-seg" style="width:${pct}%;background:${TERRAIN_META[k].color};" title="${TERRAIN_META[k].label} ${pct.toFixed(0)}%"></span>`;
    }).join('');

    const header = `
        <div class="terrain-row terrain-head">
            <span></span>
            <span class="terrain-row-val">Share</span>
            <span class="terrain-row-val">Distance</span>
            <span class="terrain-row-val">Time</span>
        </div>`;

    rows.innerHTML = header + order.map(k => {
        const pct = (acc[k].dist / totalDist) * 100;
        return `
            <div class="terrain-row terrain-row-data" data-terrain="${k}">
                <span class="terrain-row-name"><span class="chip-dot" style="background:${TERRAIN_META[k].color};opacity:1;"></span>${TERRAIN_META[k].label}</span>
                <span class="terrain-row-val">${pct.toFixed(0)}%</span>
                <span class="terrain-row-val">${(acc[k].dist / 1000).toFixed(2)} km</span>
                <span class="terrain-row-val">${formatDuration(acc[k].time)}</span>
            </div>`;
    }).join('');

    // Hover a row -> light up that terrain type on the activity map
    rows.querySelectorAll('.terrain-row-data').forEach(row => {
        const key = row.dataset.terrain;
        row.addEventListener('mouseenter', () => {
            if (!State.cls) return;
            highlightMapRanges(i => State.cls.terrain[i] === key, TERRAIN_META[key].color, 'terrain-' + key);
        });
        row.addEventListener('mouseleave', clearMapMask);
    });
}

// ==========================================
// MULTI-METRIC OVERLAY CHART (elevation + speed/power/HR)
// ==========================================
const OVERLAY_META = {
    elevation: { label: 'Elevation (m)', color: '#FC6100', axis: 'yElev' },
    speed:     { label: 'Speed (km/h)',  color: '#0EA5E9', axis: 'ySpeed' },
    power:     { label: 'Power (W)',      color: '#A855F7', axis: 'yPower' },
    hr:        { label: 'Heart Rate',     color: '#EF4444', axis: 'yHr' }
};

function initOverlayChart(activity, series) {
    // Reveal the HR toggle only if the metric exists
    const hrChip = document.getElementById('overlay-chip-hr');
    if (hrChip) hrChip.style.display = series.hasHR ? '' : 'none';
    if (!series.hasHR) State.overlayMetrics.hr = false;

    const dataFor = {
        elevation: series.elevations,
        speed: series.speeds,
        power: series.powers,
        hr: series.heartRates
    };

    const buildAndRender = () => {
        if (State.overlayChart) { State.overlayChart.destroy(); State.overlayChart = null; }

        const datasets = [];
        const scales = {
            x: {
                type: 'category',
                grid: { color: 'rgba(255,255,255,0.05)' },
                ticks: { color: '#9CA3AF', maxTicksLimit: 10 },
                title: { display: true, text: 'Distance (km)', color: '#9CA3AF' }
            }
        };

        let firstAxis = true;
        Object.keys(OVERLAY_META).forEach(metric => {
            if (!State.overlayMetrics[metric]) return;
            if (metric === 'hr' && !series.hasHR) return;

            const meta = OVERLAY_META[metric];
            datasets.push({
                label: meta.label,
                data: dataFor[metric],
                borderColor: meta.color,
                backgroundColor: meta.color + '22',
                borderWidth: 2,
                pointRadius: 0,
                pointHoverRadius: 4,
                tension: 0.15,
                spanGaps: true,
                fill: metric === 'elevation',
                yAxisID: meta.axis
            });
            scales[meta.axis] = {
                type: 'linear',
                position: firstAxis ? 'left' : 'right',
                grid: { drawOnChartArea: firstAxis, color: 'rgba(255,255,255,0.05)' },
                ticks: { color: meta.color },
                title: { display: true, text: meta.label, color: meta.color }
            };
            firstAxis = false;
        });

        State.overlayChart = new Chart(document.getElementById('chart-overlay').getContext('2d'), {
            type: 'line',
            data: { labels: series.labels, datasets },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                animation: false,
                interaction: { mode: 'index', intersect: false },
                plugins: { legend: { display: true, labels: { color: '#E5E7EB', boxWidth: 12, font: { size: 10 } } } },
                scales
            }
        });
    };

    // Wire toggle chips (rebind each load so closures capture current series)
    const toggles = document.getElementById('overlay-toggles');
    if (toggles) {
        toggles.querySelectorAll('.overlay-chip').forEach(chip => {
            const metric = chip.dataset.metric;
            chip.classList.toggle('active', !!State.overlayMetrics[metric]);
            chip.onclick = () => {
                State.overlayMetrics[metric] = !State.overlayMetrics[metric];
                chip.classList.toggle('active', State.overlayMetrics[metric]);
                buildAndRender();
            };
        });
    }

    buildAndRender();
}

// ==========================================
// TIME-IN-ZONE DISTRIBUTION (Power + Speed)
// ==========================================
function computeTimeInZones(points, valueFn, zones) {
    const seconds = new Array(zones.length).fill(0);
    points.forEach(p => {
        const dt = p.timeDiff || 0;
        if (dt <= 0) return;
        const v = valueFn(p);
        if (v == null || isNaN(v)) return;
        for (let z = 0; z < zones.length; z++) {
            if (v >= zones[z].min && v < zones[z].max) { seconds[z] += dt; break; }
        }
    });
    return seconds;
}

function powerZoneModel(ftp) {
    // Coggan 7-zone model as fractions of FTP
    return [
        { name: 'Z1 Recovery',     min: 0,            max: 0.55 * ftp, color: '#6B7280' },
        { name: 'Z2 Endurance',    min: 0.55 * ftp,   max: 0.75 * ftp, color: '#0EA5E9' },
        { name: 'Z3 Tempo',        min: 0.75 * ftp,   max: 0.90 * ftp, color: '#10B981' },
        { name: 'Z4 Threshold',    min: 0.90 * ftp,   max: 1.05 * ftp, color: '#FFA200' },
        { name: 'Z5 VO2 Max',      min: 1.05 * ftp,   max: 1.20 * ftp, color: '#FC6100' },
        { name: 'Z6 Anaerobic',    min: 1.20 * ftp,   max: 1.50 * ftp, color: '#EF4444' },
        { name: 'Z7 Neuromuscular', min: 1.50 * ftp,  max: Infinity,   color: '#A855F7' }
    ];
}

function speedZoneModel(sport) {
    if (sport === 'running') {
        // Running speed zones in km/h
        return [
            { name: 'Z1 <8',     min: 0,  max: 8,        color: '#6B7280' },
            { name: 'Z2 8-10',   min: 8,  max: 10,       color: '#0EA5E9' },
            { name: 'Z3 10-12',  min: 10, max: 12,       color: '#10B981' },
            { name: 'Z4 12-14',  min: 12, max: 14,       color: '#FFA200' },
            { name: 'Z5 14-16',  min: 14, max: 16,       color: '#FC6100' },
            { name: 'Z6 16+',    min: 16, max: Infinity, color: '#EF4444' }
        ];
    }
    // Cycling speed zones in km/h
    return [
        { name: 'Z1 <15',   min: 0,  max: 15,       color: '#6B7280' },
        { name: 'Z2 15-22', min: 15, max: 22,       color: '#0EA5E9' },
        { name: 'Z3 22-28', min: 22, max: 28,       color: '#10B981' },
        { name: 'Z4 28-34', min: 28, max: 34,       color: '#FFA200' },
        { name: 'Z5 34-40', min: 34, max: 40,       color: '#FC6100' },
        { name: 'Z6 40+',   min: 40, max: Infinity, color: '#EF4444' }
    ];
}

function renderZoneCharts(activity) {
    State.zoneCharts.forEach(c => c.destroy());
    State.zoneCharts = [];

    const points = activity.points;
    const ftp = (State.settings && State.settings.ftp) || 220;

    const pZones = powerZoneModel(ftp);
    const pSeconds = computeTimeInZones(points, p => p.power, pZones);

    const sZones = speedZoneModel(activity.sport);
    const sSeconds = computeTimeInZones(points, p => (p.speed || 0) * 3.6, sZones);

    // kind: 'power' | 'speed' -> which per-point classification drives map highlight
    const makeZoneChart = (canvasId, zones, secondsArr, kind) => {
        const totalSec = secondsArr.reduce((a, b) => a + b, 0) || 1;
        const minutes = secondsArr.map(s => +(s / 60).toFixed(1));
        const canvas = document.getElementById(canvasId);
        const chart = new Chart(canvas.getContext('2d'), {
            type: 'bar',
            data: {
                labels: zones.map(z => z.name),
                datasets: [{
                    data: minutes,
                    backgroundColor: zones.map(z => z.color),
                    borderRadius: 4,
                    borderWidth: 0
                }]
            },
            options: {
                responsive: true,
                maintainAspectRatio: false,
                indexAxis: 'y',
                plugins: {
                    legend: { display: false },
                    tooltip: {
                        callbacks: {
                            label: (ctx) => {
                                const sec = secondsArr[ctx.dataIndex];
                                const pct = ((sec / totalSec) * 100).toFixed(0);
                                return `${formatDuration(sec)} (${pct}%)`;
                            }
                        }
                    }
                },
                // Hover a zone bar -> light up those segments on the activity map
                onHover: (event, els) => {
                    if (!State.cls || !els.length) return;
                    const zi = els[0].index;
                    const arr = kind === 'power' ? State.cls.powerZone : State.cls.speedZone;
                    highlightMapRanges(i => arr[i] === zi, zones[zi].color, kind + '-' + zi);
                },
                scales: {
                    x: {
                        grid: { color: 'rgba(255,255,255,0.05)' },
                        ticks: { color: '#9CA3AF' },
                        title: { display: true, text: 'Minutes', color: '#9CA3AF' }
                    },
                    y: { grid: { display: false }, ticks: { color: '#9CA3AF', font: { size: 10 } } }
                }
            }
        });
        canvas.onmouseleave = clearMapMask;
        return chart;
    };

    State.zoneCharts.push(makeZoneChart('chart-power-zones', pZones, pSeconds, 'power'));
    State.zoneCharts.push(makeZoneChart('chart-speed-zones', sZones, sSeconds, 'speed'));
}

// Sync charts hover cursor & map marker
function syncChartsHover(index) {
    if (State.lastHoverIndex === index) return;
    State.lastHoverIndex = index;

    const points = State.currentActivity.points;
    if (!points || index < 0 || index >= points.length) return;

    // Move hover marker on Leaflet map
    const pt = points[index];
    State.mapHoverMarker.setLatLng([pt.lat, pt.lon]);
    
    if (!State.map.hasLayer(State.mapHoverMarker)) {
        State.mapHoverMarker.addTo(State.map);
    }

    // Set custom tooltip details inside stats card overlay
    const timeOffset = formatDuration(Math.round((new Date(pt.time) - new Date(points[0].time)) / 1000));
    
    let speedVal = '';
    if (State.currentActivity.sport === 'running') {
        speedVal = pt.speed > 0.5 ? formatPace(pt.speed) : '--:--';
    } else {
        speedVal = (pt.speed * 3.6).toFixed(1) + ' km/h';
    }

    document.getElementById('hover-info-panel').innerHTML = `
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Distance</span>
            <span class="stat-val" style="font-size: 14px;">${(pt.accumDist/1000).toFixed(2)} km</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Time Offset</span>
            <span class="stat-val" style="font-size: 14px;">${timeOffset}</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Elevation</span>
            <span class="stat-val" style="font-size: 14px;">${Math.round(pt.ele)} m</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Grade</span>
            <span class="stat-val" style="font-size: 14px;">${Math.round(pt.slope * 100)}%</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Speed</span>
            <span class="stat-val" style="font-size: 14px;">${speedVal}</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Est. Power</span>
            <span class="stat-val power-highlight" style="font-size: 14px;">${pt.power} W</span>
        </div>
    `;
}

// Closest trackpoint finder based on map coordinates
function findClosestTrackpoint(latlng, points) {
    let minDistance = Infinity;
    let closestIndex = -1;
    const lat1 = latlng.lat;
    const lon1 = latlng.lng;
    
    for (let i = 0; i < points.length; i++) {
        const dLat = points[i].lat - lat1;
        const dLon = points[i].lon - lon1;
        const distSq = dLat * dLat + dLon * dLon;
        if (distSq < minDistance) {
            minDistance = distSq;
            closestIndex = i;
        }
    }
    return closestIndex;
}

// Sync cursor & tooltips to Chart.js and hover bar when hovering over the map
function syncFromMapHover(index) {
    if (State.lastHoverIndex === index) return;
    
    // Update map marker and real-time text bar
    syncChartsHover(index);

    // Update tooltips and cursors on all visible charts
    State.charts.forEach(chart => {
        const datasetIndex = 0;
        chart.setActiveElements([{ datasetIndex, index }]);
        
        const meta = chart.getDatasetMeta(datasetIndex);
        const model = meta.data[index];
        if (model) {
            chart.tooltip.setActiveElements([{ datasetIndex, index }], { x: model.x, y: model.y });
        }
        chart.update('none'); // Update cursor position without animate transition
    });
}

// Clear all active hover cursor states on charts
function clearChartHovers() {
    State.lastHoverIndex = -1;
    State.charts.forEach(chart => {
        chart.setActiveElements([]);
        chart.tooltip.setActiveElements([], { x: 0, y: 0 });
        chart.update('none');
    });
    
    // Clear hover panel metrics back to blank stat rows
    document.getElementById('hover-info-panel').innerHTML = `
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Distance</span>
            <span class="stat-val" style="font-size: 14px;">-- km</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Time Offset</span>
            <span class="stat-val" style="font-size: 14px;">--</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Elevation</span>
            <span class="stat-val" style="font-size: 14px;">-- m</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Grade</span>
            <span class="stat-val" style="font-size: 14px;">--%</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Speed</span>
            <span class="stat-val" style="font-size: 14px;">-- km/h</span>
        </div>
        <div class="sidebar-stat-row" style="margin-bottom: 0; padding-bottom: 4px; border-bottom: 1px solid rgba(255, 255, 255, 0.04);">
            <span class="stat-lbl" style="font-size: 11px; margin-bottom: 2px;">Est. Power</span>
            <span class="stat-val power-highlight" style="font-size: 14px;">-- W</span>
        </div>
    `;
    
    // Remove hover marker from map
    if (State.map && State.mapHoverMarker && State.map.hasLayer(State.mapHoverMarker)) {
        State.mapHoverMarker.remove();
    }
}

// ==========================================
// SPILT TIMES (1KM INTERVALS)
// ==========================================
function renderSplitsTable(activity) {
    const tbody = document.getElementById('splits-tbody');
    tbody.innerHTML = '';

    const points = activity.points;
    const splitDist = 1000; // 1km in meters
    const splits = [];

    let currentSplit = 1;
    let splitStartIdx = 0;
    let accumulatedSplitDist = 0;

    for (let i = 1; i < points.length; i++) {
        const prev = points[i - 1];
        const curr = points[i];
        
        const segmentDist = curr.accumDist - prev.accumDist;
        accumulatedSplitDist += segmentDist;

        if (accumulatedSplitDist >= splitDist || i === points.length - 1) {
            // Compile split
            const startTime = new Date(points[splitStartIdx].time);
            const endTime = new Date(curr.time);
            const splitDuration = (endTime - startTime) / 1000; // seconds
            const splitElevationGain = points.slice(splitStartIdx, i + 1).reduce((acc, p, idx, arr) => {
                if (idx === 0) return 0;
                const diff = p.ele - arr[idx - 1].ele;
                return acc + (diff > 0 ? diff : 0);
            }, 0);

            // Power
            const slice = points.slice(splitStartIdx, i + 1);
            const splitAvgPower = Math.round(slice.reduce((acc, p) => acc + p.power, 0) / slice.length);

            splits.push({
                num: currentSplit,
                distance: accumulatedSplitDist,
                duration: splitDuration,
                elevGain: splitElevationGain,
                avgPower: splitAvgPower,
                startIdx: splitStartIdx,
                endIdx: i
            });

            // Reset for next split
            currentSplit++;
            splitStartIdx = i;
            accumulatedSplitDist = 0;
        }
    }

    splits.forEach(split => {
        const row = document.createElement('tr');
        row.className = 'hover-row';

        const kmDist = (split.distance / 1000).toFixed(2) + ' km';
        const paceStr = activity.sport === 'running' 
            ? formatPace(split.distance / split.duration) 
            : ((split.distance / split.duration) * 3.6).toFixed(1) + ' km/h';

        row.innerHTML = `
            <td>${split.num}</td>
            <td>${kmDist}</td>
            <td>${formatDuration(split.duration)}</td>
            <td>${paceStr}</td>
            <td>+${Math.round(split.elevGain)} m</td>
            <td class="power-highlight">${split.avgPower} W</td>
        `;

        // Highlight split on map when hovering over row
        row.addEventListener('mouseenter', () => {
            highlightMapSection(split.startIdx, split.endIdx, '#0EA5E9'); // Highlight in cyan
        });

        row.addEventListener('mouseleave', () => {
            clearMapSectionHighlight();
        });

        tbody.appendChild(row);
    });
}

function highlightMapSection(startIdx, endIdx, color = '#FC6100') {
    const points = State.currentActivity.points;
    const slice = points.slice(startIdx, endIdx + 1);
    const coords = slice.map(pt => [pt.lat, pt.lon]);

    if (State.mapSegmentHighlightLine) {
        State.mapSegmentHighlightLine.remove();
    }

    State.mapSegmentHighlightLine = L.polyline(coords, {
        color: color,
        weight: 8,
        opacity: 0.9,
        lineCap: 'round',
        lineJoin: 'round',
        className: 'route-line-highlight'
    }).addTo(State.map);
}

function clearMapSectionHighlight() {
    if (State.mapSegmentHighlightLine) {
        State.mapSegmentHighlightLine.remove();
        State.mapSegmentHighlightLine = null;
    }
}

// Highlights every route portion where predicate(pointIndex) is true on the
// activity map. Used for terrain (climb/flat/descent) and power/speed zones.
function highlightMapRanges(predicate, color, key) {
    if (!State.map || !State.currentActivity) return;
    // Skip rebuild if the same group is already highlighted (prevents flicker)
    if (key != null && State._maskKey === key && State.mapMaskLayer) return;
    State._maskKey = key;
    const points = State.currentActivity.points;

    clearMapMask();
    State.mapMaskLayer = L.layerGroup().addTo(State.map);

    let run = [];
    const flush = () => {
        if (run.length >= 2) {
            L.polyline(run, {
                color, weight: 7, opacity: 0.95,
                lineCap: 'round', lineJoin: 'round'
            }).addTo(State.mapMaskLayer);
        }
        run = [];
    };

    for (let i = 0; i < points.length; i++) {
        if (predicate(i)) {
            run.push([points[i].lat, points[i].lon]);
        } else {
            flush();
        }
    }
    flush();
}

function clearMapMask() {
    if (State.mapMaskLayer) {
        State.mapMaskLayer.remove();
        State.mapMaskLayer = null;
    }
    State._maskKey = null;
}

// ==========================================
// SEGMENTS ANALYSIS & COMPONENT BUILDING
// ==========================================
function renderActivitySegmentsTable(activity) {
    const tbody = document.getElementById('activity-segments-tbody');
    tbody.innerHTML = '';

    // Match this activity against all registered segments
    const matches = SegmentMatcher.scanActivityForSegments(activity, State.segments);

    if (matches.length === 0) {
        tbody.innerHTML = `<tr><td colspan="6" style="text-align: center; color: #9CA3AF;">No matching segments detected. Use the builder below to define one!</td></tr>`;
        return;
    }

    matches.forEach(match => {
        const row = document.createElement('tr');
        row.className = 'hover-row';

        // Calculate personal record for this segment
        const leaderboard = SegmentMatcher.scanAllActivitiesForSegment(State.activities, State.segments.find(s => s.id === match.segmentId));
        const prTraversal = leaderboard.find(t => t.activityId === activity.id); // For simplicty: best time of this activity
        
        // Find fastest time overall
        const prOverall = leaderboard[0];

        row.innerHTML = `
            <td><a href="#" class="segment-link" data-id="${match.segmentId}"><strong>${match.segmentName}</strong></a></td>
            <td>${formatDuration(match.duration)}</td>
            <td>${(match.avgSpeed * 3.6).toFixed(1)} km/h</td>
            <td class="power-highlight">${match.avgPower} W</td>
            <td>${match.vam} m/h</td>
            <td>${formatDuration(prOverall.duration)} (${prOverall.activityName.slice(0,10)}...)</td>
        `;

        // Click on segment link goes to comparison dashboard
        row.querySelector('.segment-link').addEventListener('click', (e) => {
            e.preventDefault();
            viewSegmentDetail(match.segmentId);
        });

        // Hover row highlights the segment path on map
        row.addEventListener('mouseenter', () => {
            highlightMapSection(match.startIndex, match.endIndex, '#22C55E'); // Highlight in Green
        });

        row.addEventListener('mouseleave', () => {
            clearMapSectionHighlight();
        });

        tbody.appendChild(row);
    });
}

function setupSegmentBuilder(activity) {
    const points = activity.points;
    const startRange = document.getElementById('segment-start-range');
    const endRange = document.getElementById('segment-end-range');
    const displayInfo = document.getElementById('segment-builder-info');
    const saveBtn = document.getElementById('btn-save-segment');
    const nameInput = document.getElementById('segment-name-input');

    // Configure range attributes
    startRange.min = 0;
    startRange.max = points.length - 2;
    startRange.value = 0;

    endRange.min = 1;
    endRange.max = points.length - 1;
    endRange.value = points.length - 1;

    State.segmentBuilderStartIdx = 0;
    State.segmentBuilderEndIdx = 0;

    const updateBuilderUI = () => {
        const startIdx = parseInt(startRange.value);
        const endIdx = parseInt(endRange.value);

        // Force indices validation
        if (startIdx >= endIdx) {
            startRange.value = endIdx - 1;
            return;
        }

        State.segmentBuilderStartIdx = startIdx;
        State.segmentBuilderEndIdx = endIdx;


        const startPt = points[startIdx];
        const endPt = points[endIdx];
        
        const distance = endPt.accumDist - startPt.accumDist;
        const elevGain = points.slice(startIdx, endIdx + 1).reduce((acc, p, idx, arr) => {
            if (idx === 0) return 0;
            const diff = p.ele - arr[idx - 1].ele;
            return acc + (diff > 0 ? diff : 0);
        }, 0);

        // Print distance in kilometers along with point indices in real-time
        document.getElementById('slider-start-lbl').textContent = `Start: ${(startPt.accumDist / 1000).toFixed(2)} km (Point ${startIdx})`;
        document.getElementById('slider-end-lbl').textContent = `End: ${(endPt.accumDist / 1000).toFixed(2)} km (Point ${endIdx})`;

        displayInfo.innerHTML = `
            <strong>Length:</strong> ${(distance / 1000).toFixed(2)} km | 
            <strong>Elev Gain:</strong> ${Math.round(elevGain)} m
        `;

        // Highlight segment building in rose on the map instantly
        highlightMapSection(startIdx, endIdx, '#E11D48');
    };

    startRange.oninput = updateBuilderUI;
    endRange.oninput = updateBuilderUI;

    updateBuilderUI();

    // Save segment
    saveBtn.onclick = () => {
        const name = nameInput.value.trim();
        if (!name) {
            alert('Please give the segment a name.');
            return;
        }

        try {
            const segment = SegmentMatcher.createSegmentFromActivity(
                name,
                State.segmentBuilderStartIdx,
                State.segmentBuilderEndIdx,
                points
            );

            DB.saveSegment(segment);
            State.segments = DB.getSegments();
            
            // Reload tables
            renderActivitySegmentsTable(activity);
            
            // Reset input
            nameInput.value = '';
            alert(`Segment "${name}" created successfully and saved globally!`);
            clearMapSectionHighlight();
        } catch (err) {
            alert(err.message);
        }
    };

    // Auto-detect climbs and save each as a climb segment
    const detectBtn = document.getElementById('btn-detect-climbs');
    const detectStatus = document.getElementById('detect-climbs-status');
    if (detectBtn) {
        detectBtn.onclick = () => {
            const climbs = SegmentMatcher.detectClimbs(points);

            if (climbs.length === 0) {
                if (detectStatus) detectStatus.textContent = 'No sustained climbs found in this activity.';
                return;
            }

            // Skip climbs whose start coincides with an already-saved climb (~25 m)
            const existingClimbs = State.segments.filter(s => s.isClimb);
            const isDuplicate = (climb) => existingClimbs.some(s =>
                SegmentMatcher.calculateDistance(
                    points[climb.startIdx].lat, points[climb.startIdx].lon,
                    s.startCoord.lat, s.startCoord.lon
                ) < 25
            );

            const fresh = climbs.filter(c => !isDuplicate(c));
            const skipped = climbs.length - fresh.length;

            if (fresh.length === 0) {
                if (detectStatus) detectStatus.textContent = `Found ${climbs.length} climb(s), all already saved.`;
                return;
            }

            const summary = fresh.map((c, i) =>
                `${i + 1}. ${(c.distance / 1000).toFixed(2)} km @ ${(c.avgGrade * 100).toFixed(1)}% · +${Math.round(c.elevGain)} m · ${c.category}`
            ).join('\n');

            const proceed = confirm(
                `Detected ${fresh.length} climb(s)${skipped ? ` (${skipped} already saved, skipped)` : ''}:\n\n${summary}\n\nSave them all as climb segments?`
            );
            if (!proceed) return;

            fresh.forEach(c => {
                const seg = SegmentMatcher.createClimbSegment(c, points);
                DB.saveSegment(seg);
            });
            State.segments = DB.getSegments();

            renderActivitySegmentsTable(activity);
            if (detectStatus) detectStatus.textContent = `Saved ${fresh.length} climb segment(s).`;

            // Briefly preview the steepest detected climb on the map
            const steepest = fresh.reduce((a, b) => (b.avgGrade > a.avgGrade ? b : a), fresh[0]);
            highlightMapSection(steepest.startIdx, steepest.endIdx, '#10B981');
        };
    }
}

// ==========================================
// SEGMENTS TAB VIEW
// ==========================================
function renderSegmentsTab() {
    const list = document.getElementById('global-segments-list');
    list.innerHTML = '';

    if (State.segments.length === 0) {
        list.innerHTML = `<p style="color: #9CA3AF;">No custom segments created yet. Create one inside any activity analysis page!</p>`;
        return;
    }

    State.segments.forEach(seg => {
        const item = document.createElement('div');
        item.className = 'segment-list-card glass hover-lift';
        
        // Scan for leaderboard counts
        const leaderboard = SegmentMatcher.scanAllActivitiesForSegment(State.activities, seg);
        const uniqueAthletes = new Set(leaderboard.map(l => l.activityId)).size;

        item.innerHTML = `
            <div class="seg-item-header">
                <h3>${seg.name}</h3>
                <div style="display:flex; flex-direction:column; align-items:flex-end; gap:6px;">
                    <span class="seg-dist-badge">${(seg.distance / 1000).toFixed(2)} km</span>
                    ${seg.isClimb ? `<span class="seg-climb-badge">${seg.category}</span>` : ''}
                </div>
            </div>
            <div class="seg-item-body">
                <p>Traversed <strong>${leaderboard.length} times</strong> across <strong>${State.activities.length} total activities</strong>.</p>
                ${leaderboard.length > 0 ? `
                    <div class="seg-pr-preview">
                        👑 <strong>Leader:</strong> ${leaderboard[0].activityName} - <span>${formatDuration(leaderboard[0].duration)}</span>
                    </div>
                ` : '<div class="seg-pr-preview">No completions recorded yet.</div>'}
            </div>
            <div class="seg-item-footer">
                <button class="btn btn-primary btn-sm btn-view-seg" data-id="${seg.id}">Compare Activities</button>
                <button class="btn btn-danger btn-sm btn-delete-seg" data-id="${seg.id}">Delete</button>
            </div>
        `;

        item.querySelector('.btn-view-seg').onclick = () => {
            viewSegmentDetail(seg.id);
        };
        item.querySelector('.btn-delete-seg').onclick = (e) => {
            e.stopPropagation();
            if (confirm(`Are you sure you want to delete segment "${seg.name}"?`)) {
                DB.deleteSegment(seg.id);
                State.segments = DB.getSegments();
                renderSegmentsTab();
            }
        };

        list.appendChild(item);
    });
}

// ==========================================
// SEGMENT COMPARISON / LEADERBOARD VIEW
// ==========================================
// Inline rename for a segment (mirrors the activity title editor).
function setupSegmentRename(segment) {
    const titleH1 = document.getElementById('seg-detail-title');
    const titleInput = document.getElementById('seg-detail-title-input');
    const editBtn = document.getElementById('btn-edit-seg-title');
    if (!titleH1 || !titleInput || !editBtn) return;

    titleH1.textContent = segment.name;
    titleInput.value = segment.name;

    const enter = () => {
        titleH1.classList.add('hidden');
        editBtn.classList.add('hidden');
        titleInput.classList.remove('hidden');
        titleInput.focus();
        titleInput.select();
    };

    const exit = (save = true) => {
        titleInput.classList.add('hidden');
        titleH1.classList.remove('hidden');
        editBtn.classList.remove('hidden');
        if (save) {
            const newName = titleInput.value.trim();
            if (newName && newName !== segment.name) {
                segment.name = newName;
                titleH1.textContent = newName;
                DB.saveSegment(segment);
                State.segments = DB.getSegments();
            }
        } else {
            titleInput.value = segment.name;
        }
    };

    titleH1.onclick = enter;
    editBtn.onclick = enter;
    titleInput.onblur = () => exit(true);
    titleInput.onkeydown = (e) => {
        if (e.key === 'Enter') { e.preventDefault(); titleInput.blur(); }
        else if (e.key === 'Escape') { exit(false); }
    };
}

// Renders the climb summary stats + stored elevation/gradient profile.
function renderClimbProfileCard(segment) {
    const card = document.getElementById('climb-profile-card');
    if (!card) return;

    // Show for any segment that carries an elevation profile (climbs or manual).
    const hasProfile = Array.isArray(segment.profile) && segment.profile.length >= 2;
    if (!segment.isClimb && !hasProfile) {
        card.style.display = 'none';
        if (State.climbProfileChart) { State.climbProfileChart.destroy(); State.climbProfileChart = null; }
        return;
    }

    card.style.display = '';

    const avgG = segment.avgGrade != null ? (segment.avgGrade * 100).toFixed(1) + '%' : '--';
    const maxG = segment.maxGrade != null ? (segment.maxGrade * 100).toFixed(1) + '%' : '--';
    const gain = segment.elevGain != null ? Math.round(segment.elevGain) + ' m' : '--';
    const len = (segment.distance / 1000).toFixed(2) + ' km';

    const stat = (label, value, accent) =>
        `<div class="climb-stat">
            <span class="climb-stat-label">${label}</span>
            <span class="climb-stat-value${accent ? ' accent' : ''}">${value}</span>
        </div>`;

    // Category only applies to detected climbs; manual segments omit it.
    document.getElementById('climb-stats').innerHTML =
        (segment.isClimb ? stat('Category', segment.category || '--') : '') +
        stat('Length', len) +
        stat('Elevation Gain', gain) +
        stat('Avg Gradient', avgG, true) +
        stat('Max Gradient', maxG, true);

    // Profile chart (only when the stored path exists — older climbs may lack it)
    if (State.climbProfileChart) { State.climbProfileChart.destroy(); State.climbProfileChart = null; }
    const wrapper = document.querySelector('#climb-profile-card .chart-wrapper');
    const titleEl = document.querySelector('#climb-profile-card .chart-title');

    if (!segment.profile || segment.profile.length < 2) {
        if (wrapper) wrapper.style.display = 'none';
        if (titleEl) titleEl.style.display = 'none';
        return;
    }
    if (wrapper) wrapper.style.display = '';
    if (titleEl) { titleEl.style.display = ''; titleEl.textContent = segment.isClimb ? 'Climb Profile' : 'Elevation Profile'; }

    const ctx = document.getElementById('chart-climb-profile').getContext('2d');
    const grad = ctx.createLinearGradient(0, 0, 0, 200);
    grad.addColorStop(0, 'rgba(252, 97, 0, 0.45)');
    grad.addColorStop(1, 'rgba(252, 97, 0, 0.02)');

    State.climbProfileChart = new Chart(ctx, {
        type: 'line',
        data: {
            datasets: [{
                data: segment.profile.map(p => ({ x: p.dist, y: p.ele })),
                borderColor: '#FC6100',
                backgroundColor: grad,
                borderWidth: 2,
                pointRadius: 0,
                fill: true,
                tension: 0.2
            }]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            animation: false,
            interaction: { mode: 'index', intersect: false },
            plugins: {
                legend: { display: false },
                tooltip: {
                    callbacks: {
                        title: (items) => `${(+items[0].parsed.x).toFixed(2)} km`,
                        label: (item) => {
                            const p = segment.profile[item.dataIndex];
                            return `${Math.round(p.ele)} m · ${p.grade}% grade`;
                        }
                    }
                }
            },
            // Hover the profile -> drop a marker on the segment map
            onHover: (event, els) => {
                if (!els.length) return;
                placeClimbMarker(segment.profile[els[0].index]);
            },
            scales: {
                x: {
                    type: 'linear',
                    title: { display: true, text: 'Distance (km)', color: '#9CA3AF' },
                    ticks: { color: '#9CA3AF', maxTicksLimit: 8, callback: v => Number(v).toFixed(1) },
                    grid: { color: 'rgba(255,255,255,0.05)' }
                },
                y: {
                    title: { display: true, text: 'Elevation (m)', color: '#9CA3AF' },
                    ticks: { color: '#9CA3AF' },
                    grid: { color: 'rgba(255,255,255,0.05)' }
                }
            }
        }
    });

    document.getElementById('chart-climb-profile').onmouseleave = clearClimbMarker;
}

// --- Climb profile <-> segment map sync helpers ---
function placeClimbMarker(profilePoint) {
    if (!State.segMap || !profilePoint) return;
    if (!State.climbMarker) {
        State.climbMarker = L.marker([profilePoint.lat, profilePoint.lon], {
            icon: makeSegHoverIcon('#FC6100'), zIndexOffset: 1200
        });
    } else {
        State.climbMarker.setLatLng([profilePoint.lat, profilePoint.lon]);
    }
    if (!State.segMap.hasLayer(State.climbMarker)) State.climbMarker.addTo(State.segMap);
}

function clearClimbMarker() {
    if (State.climbMarker && State.segMap && State.segMap.hasLayer(State.climbMarker)) {
        State.segMap.removeLayer(State.climbMarker);
    }
}

function nearestProfileIndex(profile, latlng) {
    let best = -1, bd = Infinity;
    for (let i = 0; i < profile.length; i++) {
        const dLat = profile[i].lat - latlng.lat;
        const dLon = profile[i].lon - latlng.lng;
        const d = dLat * dLat + dLon * dLon;
        if (d < bd) { bd = d; best = i; }
    }
    return { index: best, distSq: bd };
}

// Map hover -> highlight the matching point on the climb profile chart (vice versa)
function syncClimbProfileFromMap(latlng) {
    const seg = State.currentSegment;
    const chart = State.climbProfileChart;
    if (!seg || !seg.profile || seg.profile.length < 2 || !chart) return;

    const { index, distSq } = nearestProfileIndex(seg.profile, latlng);
    if (index < 0 || distSq > 0.0000025) return; // ~ within ~150 m, else ignore

    placeClimbMarker(seg.profile[index]);
    const meta = chart.getDatasetMeta(0);
    const model = meta.data[index];
    chart.setActiveElements([{ datasetIndex: 0, index }]);
    if (model) chart.tooltip.setActiveElements([{ datasetIndex: 0, index }], { x: model.x, y: model.y });
    chart.update('none');
}

function viewSegmentDetail(segmentId) {
    const segment = State.segments.find(s => s.id === segmentId);
    if (!segment) return;

    State.currentSegment = segment;
    switchTab('segment-detail');

    document.getElementById('seg-detail-title').textContent = segment.name;
    document.getElementById('seg-detail-meta').textContent = `Distance: ${(segment.distance/1000).toFixed(2)} km`;
    setupSegmentRename(segment);

    // 0. Climb summary + stored profile (climb segments only)
    renderClimbProfileCard(segment);

    // 1. Calculate Leaderboard
    const leaderboard = SegmentMatcher.scanAllActivitiesForSegment(State.activities, segment);

    // 2. Render Leaderboard Table
    const tbody = document.getElementById('segment-leaderboard-tbody');
    tbody.innerHTML = '';

    if (leaderboard.length === 0) {
        tbody.innerHTML = `<tr><td colspan="7" style="text-align: center; color: #9CA3AF;">No traversal times matched. Upload activities traversing this route!</td></tr>`;
        // Hide the on-map comparison UI (and tear down any stale map/charts)
        setupSegmentComparison(segment, []);
        if (window.segmentCompareChartInst) window.segmentCompareChartInst.destroy();
        return;
    }

    leaderboard.forEach((m, idx) => {
        const row = document.createElement('tr');
        row.className = 'hover-row';

        const rank = idx === 0 ? '🥇 1' : idx === 1 ? '🥈 2' : idx === 2 ? '🥉 3' : (idx + 1);
        const dateStr = new Date(m.activityDate).toLocaleDateString();

        row.innerHTML = `
            <td>${rank}</td>
            <td><a href="#" class="leader-act-link" data-id="${m.activityId}"><strong>${m.activityName}</strong></a></td>
            <td>${formatDuration(m.duration)}</td>
            <td>${(m.avgSpeed * 3.6).toFixed(1)} km/h</td>
            <td class="power-highlight">${m.avgPower} W</td>
            <td>${m.vam} m/h</td>
            <td>${dateStr}</td>
        `;

        row.querySelector('.leader-act-link').onclick = (e) => {
            e.preventDefault();
            viewActivityDetails(m.activityId);
        };

        tbody.appendChild(row);
    });

    // 3. Render Compare Chart (Top-10 bar overview)
    renderSegmentCompareChart(leaderboard);

    // 4. Build per-traversal data and the on-map comparison experience
    setupSegmentComparison(segment, leaderboard);
}

// ==========================================
// SEGMENT ON-MAP COMPARISON (A vs B)
// ==========================================
const SEG_COLORS = { A: '#FC6100', B: '#0EA5E9' };

// Convert one leaderboard match into a self-contained traversal (sliced points
// re-based to the segment start: distance in km, elapsed seconds from entry).
function buildSegmentTraversal(match) {
    const act = State.activities.find(a => a.id === match.activityId);
    if (!act || !act.points) return null;

    const slice = act.points.slice(match.startIndex, match.endIndex + 1);
    if (slice.length < 2) return null;

    const t0 = new Date(slice[0].time);
    const d0 = slice[0].accumDist;

    const points = slice.map(p => ({
        lat: p.lat,
        lon: p.lon,
        ele: p.ele,
        power: p.power || 0,
        speedKmh: (p.speed || 0) * 3.6,
        dist: (p.accumDist - d0) / 1000,                 // km from segment entry
        elapsed: (new Date(p.time) - t0) / 1000           // seconds from entry
    }));

    const dateStr = new Date(match.activityDate).toLocaleDateString();
    return {
        key: match.id,
        match,
        label: `${match.activityName} · ${dateStr} · ${formatDuration(match.duration)}`,
        points
    };
}

function setupSegmentComparison(segment, leaderboard) {
    // Map every traversal (a leaderboard entry == one traversal of the segment)
    State.segTraversals = leaderboard
        .map(buildSegmentTraversal)
        .filter(Boolean);

    const controls = document.getElementById('seg-compare-controls');
    const chartsWrap = document.getElementById('seg-compare-charts');
    const mapCard = document.querySelector('.seg-map-card');
    const selA = document.getElementById('seg-select-a');
    const selB = document.getElementById('seg-select-b');

    if (State.segTraversals.length === 0) {
        // Nothing matched: hide the comparison UI gracefully and tear down map/charts
        if (controls) controls.style.display = 'none';
        if (chartsWrap) chartsWrap.style.display = 'none';
        if (mapCard) mapCard.style.display = 'none';
        if (State.segMap) { State.segMap.remove(); State.segMap = null; }
        State.segCharts.forEach(c => c.destroy());
        State.segCharts = [];
        return;
    }

    if (controls) controls.style.display = '';
    if (chartsWrap) chartsWrap.style.display = '';
    if (mapCard) mapCard.style.display = '';

    // Populate selectors
    const optionsHtml = State.segTraversals
        .map((t, i) => `<option value="${t.key}">#${i + 1} — ${t.label}</option>`)
        .join('');

    selA.innerHTML = optionsHtml;
    selB.innerHTML = `<option value="none">None (single activity)</option>` + optionsHtml;

    // Defaults: fastest as A, 2nd fastest as B (if it exists)
    selA.value = State.segTraversals[0].key;
    selB.value = State.segTraversals[1] ? State.segTraversals[1].key : 'none';

    selA.onchange = renderSegmentComparison;
    selB.onchange = renderSegmentComparison;

    renderSegmentComparison();
}

function renderSegmentComparison() {
    const selA = document.getElementById('seg-select-a');
    const selB = document.getElementById('seg-select-b');

    const aTrav = State.segTraversals.find(t => t.key === selA.value) || State.segTraversals[0];
    const bTrav = selB.value === 'none' ? null : State.segTraversals.find(t => t.key === selB.value);

    State.segActive = { A: aTrav, B: bTrav };

    initSegmentMap(aTrav, bTrav);
    renderSegmentCompareCharts(aTrav, bTrav);

    document.getElementById('seg-hover-readout').innerHTML =
        'Hover the charts or the map to compare rider positions along the segment.';
}

function makeSegHoverIcon(color) {
    return L.divIcon({
        className: '',
        html: `<div style="width:16px;height:16px;border-radius:50%;background:${color};border:2.5px solid #fff;box-shadow:0 0 10px ${color};"></div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
    });
}

function initSegmentMap(aTrav, bTrav) {
    const container = document.getElementById('segment-detail-map');
    if (!container) return;

    if (State.segMap) {
        State.segMap.remove();
        State.segMap = null;
    }
    State.segMarkers = { A: null, B: null };
    State.climbMarker = null;

    State.segMap = L.map(container, { zoomControl: true, scrollWheelZoom: true })
        .setView([aTrav.points[0].lat, aTrav.points[0].lon], 14);

    L.tileLayer('https://{s}.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}{r}.png', {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors &copy; <a href="https://carto.com/attributions">CARTO</a>',
        subdomains: 'abcd',
        maxZoom: 20
    }).addTo(State.segMap);

    const allLatLngs = [];

    // Draw A route (solid orange)
    const aLatLngs = aTrav.points.map(p => [p.lat, p.lon]);
    allLatLngs.push(...aLatLngs);
    L.polyline(aLatLngs, {
        color: SEG_COLORS.A, weight: 5, opacity: 0.95,
        lineCap: 'round', lineJoin: 'round', className: 'route-line-glow'
    }).addTo(State.segMap);

    // Draw B route (dashed blue) if comparing
    if (bTrav) {
        const bLatLngs = bTrav.points.map(p => [p.lat, p.lon]);
        allLatLngs.push(...bLatLngs);
        L.polyline(bLatLngs, {
            color: SEG_COLORS.B, weight: 4, opacity: 0.9,
            dashArray: '6 8', lineCap: 'round', lineJoin: 'round'
        }).addTo(State.segMap);
    }

    // Start / end markers (segment boundary, from A)
    const startIcon = L.divIcon({ className: 'custom-map-marker marker-start', html: '<div class="marker-dot-start"></div>', iconSize: [12, 12] });
    const endIcon = L.divIcon({ className: 'custom-map-marker marker-end', html: '<div class="marker-dot-end"></div>', iconSize: [12, 12] });
    L.marker([aTrav.points[0].lat, aTrav.points[0].lon], { icon: startIcon }).addTo(State.segMap).bindPopup('Segment Start');
    const aEnd = aTrav.points[aTrav.points.length - 1];
    L.marker([aEnd.lat, aEnd.lon], { icon: endIcon }).addTo(State.segMap).bindPopup('Segment End');

    // Hover markers (added on demand)
    State.segMarkers.A = L.marker([aTrav.points[0].lat, aTrav.points[0].lon], { icon: makeSegHoverIcon(SEG_COLORS.A), zIndexOffset: 1000 });
    if (bTrav) {
        State.segMarkers.B = L.marker([bTrav.points[0].lat, bTrav.points[0].lon], { icon: makeSegHoverIcon(SEG_COLORS.B), zIndexOffset: 1000 });
    }

    State.segMap.fitBounds(L.latLngBounds(allLatLngs), { padding: [30, 30] });

    // Map hover -> derive distance along A and sync both riders (+ climb profile)
    State.segMap.on('mousemove', (e) => {
        const idx = findClosestTrackpoint(e.latlng, aTrav.points);
        if (idx !== -1) syncSegmentHover(aTrav.points[idx].dist);
        syncClimbProfileFromMap(e.latlng);
    });
    State.segMap.on('mouseout', () => { clearSegmentHover(); clearClimbMarker(); });

    setTimeout(() => { if (State.segMap) State.segMap.invalidateSize(); }, 60);
}

function renderSegmentCompareCharts(aTrav, bTrav) {
    State.segCharts.forEach(c => c.destroy());
    State.segCharts = [];

    const datasetFor = (trav, color, yKey, dashed) => ({
        label: trav.label,
        data: trav.points.map(p => ({ x: p.dist, y: p[yKey] })),
        borderColor: color,
        backgroundColor: color + '20',
        borderWidth: 2,
        borderDash: dashed ? [6, 6] : [],
        pointRadius: 0,
        tension: 0.25,
        fill: false
    });

    const baseScales = (yTitle, yTickFmt) => ({
        x: {
            type: 'linear',
            title: { display: true, text: 'Distance (km)', color: '#9CA3AF' },
            ticks: { color: '#9CA3AF', maxTicksLimit: 8, callback: v => Number(v).toFixed(1) },
            grid: { color: 'rgba(255,255,255,0.05)' }
        },
        y: {
            title: { display: true, text: yTitle, color: '#9CA3AF' },
            ticks: { color: '#9CA3AF', callback: yTickFmt || (v => v) },
            grid: { color: 'rgba(255,255,255,0.05)' }
        }
    });

    const makeOptions = (yTitle, yTickFmt) => ({
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'nearest', axis: 'x', intersect: false },
        scales: baseScales(yTitle, yTickFmt),
        plugins: {
            legend: { display: true, labels: { color: '#E5E7EB', boxWidth: 12, font: { size: 10 } } }
        },
        onHover: (event, _els, chart) => {
            const area = chart.chartArea;
            if (!area || event.x < area.left || event.x > area.right) return;
            const xVal = chart.scales.x.getValueForPixel(event.x);
            if (xVal == null || isNaN(xVal)) return;
            syncSegmentHover(xVal);
        }
    });

    // Speed chart
    const speedData = [datasetFor(aTrav, SEG_COLORS.A, 'speedKmh', false)];
    if (bTrav) speedData.push(datasetFor(bTrav, SEG_COLORS.B, 'speedKmh', true));
    const speedChart = new Chart(document.getElementById('chart-seg-speed').getContext('2d'), {
        type: 'line',
        data: { datasets: speedData },
        options: makeOptions('Speed (km/h)', v => v + '')
    });

    // Elapsed-time chart
    const timeData = [datasetFor(aTrav, SEG_COLORS.A, 'elapsed', false)];
    if (bTrav) timeData.push(datasetFor(bTrav, SEG_COLORS.B, 'elapsed', true));
    const timeChart = new Chart(document.getElementById('chart-seg-time').getContext('2d'), {
        type: 'line',
        data: { datasets: timeData },
        options: makeOptions('Elapsed Time', v => formatDuration(v))
    });

    // Clear markers when leaving either chart
    [speedChart, timeChart].forEach(ch => {
        ch.canvas.onmouseleave = clearSegmentHover;
    });

    State.segCharts = [speedChart, timeChart];
}

// Find nearest point in a traversal by along-segment distance (km)
function nearestByDist(points, distKm) {
    let best = points[0];
    let bestDelta = Infinity;
    for (let i = 0; i < points.length; i++) {
        const delta = Math.abs(points[i].dist - distKm);
        if (delta < bestDelta) { bestDelta = delta; best = points[i]; }
    }
    return best;
}

function placeSegMarker(which, pt) {
    const m = State.segMarkers[which];
    if (!m || !State.segMap) return;
    m.setLatLng([pt.lat, pt.lon]);
    if (!State.segMap.hasLayer(m)) m.addTo(State.segMap);
}

function clearSegmentHover() {
    ['A', 'B'].forEach(which => {
        const m = State.segMarkers[which];
        if (m && State.segMap && State.segMap.hasLayer(m)) State.segMap.removeLayer(m);
    });
    const readout = document.getElementById('seg-hover-readout');
    if (readout) readout.innerHTML = 'Hover the charts or the map to compare rider positions along the segment.';
}

// Move both riders to the same along-segment distance and show the time gap
function syncSegmentHover(distKm) {
    const active = State.segActive;
    if (!active || !active.A) return;

    const aPt = nearestByDist(active.A.points, distKm);
    placeSegMarker('A', aPt);

    let bPt = null;
    if (active.B) {
        bPt = nearestByDist(active.B.points, distKm);
        placeSegMarker('B', bPt);
    }

    const fmtRow = (color, name, pt) => `
        <span style="display:inline-flex;align-items:center;gap:6px;">
            <span class="seg-color-dot" style="background:${color};"></span>
            <strong>${pt.speedKmh.toFixed(1)} km/h</strong>
            <span style="color:var(--text-muted);">@ ${formatDuration(pt.elapsed)}</span>
        </span>`;

    let html = `<div style="display:flex;flex-wrap:wrap;gap:14px;align-items:center;">
        <span style="color:var(--text-muted);font-size:12px;">@ ${distKm.toFixed(2)} km</span>
        ${fmtRow(SEG_COLORS.A, 'A', aPt)}`;

    if (bPt) {
        html += fmtRow(SEG_COLORS.B, 'B', bPt);
        const gap = bPt.elapsed - aPt.elapsed; // >0 => A reached this point sooner (A ahead)
        const leader = gap > 0 ? 'A' : 'B';
        const leadColor = gap > 0 ? SEG_COLORS.A : SEG_COLORS.B;
        html += `<span style="display:inline-flex;align-items:center;gap:6px;">
            <span class="seg-color-dot" style="background:${leadColor};"></span>
            <strong style="color:${leadColor};">${leader} leads by ${formatDuration(Math.abs(gap))}</strong>
        </span>`;
    }
    html += '</div>';

    const readout = document.getElementById('seg-hover-readout');
    if (readout) readout.innerHTML = html;
}

function renderSegmentCompareChart(leaderboard) {
    const canvas = document.getElementById('chart-segment-compare');
    const ctx = canvas.getContext('2d');

    // Destroy existing chart if it's there
    if (window.segmentCompareChartInst) {
        window.segmentCompareChartInst.destroy();
    }

    // Top 10 activities for comparison
    const topData = leaderboard.slice(0, 10);
    const labels = topData.map(d => d.activityName.slice(0, 15) + '...');
    const times = topData.map(d => d.duration); // seconds
    const powers = topData.map(d => d.avgPower); // Watts

    window.segmentCompareChartInst = new Chart(ctx, {
        type: 'bar',
        data: {
            labels,
            datasets: [
                {
                    label: 'Segment Time (s)',
                    data: times,
                    backgroundColor: 'rgba(252, 97, 0, 0.7)',
                    borderColor: '#FC6100',
                    borderWidth: 1.5,
                    yAxisID: 'y'
                },
                {
                    label: 'Avg Power (W)',
                    data: powers,
                    backgroundColor: 'rgba(168, 85, 247, 0.7)',
                    borderColor: '#A855F7',
                    borderWidth: 1.5,
                    yAxisID: 'y1'
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            scales: {
                x: {
                    ticks: { color: '#9CA3AF' },
                    grid: { color: 'rgba(255, 255, 255, 0.05)' }
                },
                y: {
                    type: 'linear',
                    position: 'left',
                    ticks: {
                        color: '#9CA3AF',
                        callback: function(value) { return formatDuration(value); }
                    },
                    title: { display: true, text: 'Time', color: '#9CA3AF' },
                    grid: { color: 'rgba(255, 255, 255, 0.05)' }
                },
                y1: {
                    type: 'linear',
                    position: 'right',
                    ticks: { color: '#9CA3AF' },
                    title: { display: true, text: 'Avg Power (W)', color: '#9CA3AF' },
                    grid: { drawOnChartArea: false } // Avoid cluttering
                }
            },
            plugins: {
                legend: {
                    labels: { color: '#E5E7EB' }
                }
            }
        }
    });
}

// ==========================================
// SETTINGS PANEL & RE-CALCULATE
// ==========================================
function setupSettingsPanel() {
    const settings = State.settings;

    document.getElementById('set-rider-weight').value = settings.riderWeight;
    document.getElementById('set-bike-weight').value = settings.bikeWeight;
    document.getElementById('set-cda').value = settings.dragArea;
    document.getElementById('set-crr').value = settings.rollingCoeff;
    document.getElementById('set-efficiency').value = settings.drivetrainEff;
    document.getElementById('set-ftp').value = settings.ftp ?? 220;
    document.getElementById('set-default-sport').value = settings.defaultSport;

    const settingsForm = document.getElementById('settings-form');
    
    // Save settings and trigger optional recalculation
    settingsForm.onsubmit = (e) => {
        e.preventDefault();

        const updated = {
            riderWeight: parseFloat(document.getElementById('set-rider-weight').value),
            bikeWeight: parseFloat(document.getElementById('set-bike-weight').value),
            dragArea: parseFloat(document.getElementById('set-cda').value),
            rollingCoeff: parseFloat(document.getElementById('set-crr').value),
            drivetrainEff: parseFloat(document.getElementById('set-efficiency').value),
            ftp: parseInt(document.getElementById('set-ftp').value, 10) || 220,
            defaultSport: document.getElementById('set-default-sport').value
        };

        DB.saveSettings(updated);
        State.settings = updated;

        // Ask for power values update
        if (State.activities.length > 0) {
            if (confirm('Settings saved successfully! Do you want to recalculate estimated power values for all existing activities based on these new settings? (This might take a moment)')) {
                recalculateAllPower(updated);
            }
        } else {
            alert('Settings saved successfully!');
        }
    };
}

function recalculateAllPower(settings) {
    const loadingOverlay = document.getElementById('loading-overlay');
    loadingOverlay.classList.remove('hidden');

    setTimeout(() => {
        try {
            State.activities.forEach(act => {
                const results = PowerEstimator.processPointsAndEstimatePower(
                    act.points,
                    settings,
                    act.sport
                );
                
                act.points = results.points;
                act.avgPower = results.avgPower;
                act.maxPower = results.maxPower;
                act.energy = results.energy;

                DB.saveActivity(act);
            });

            State.activities = DB.getActivities();
            alert('Power recalculation for all activities complete!');
        } catch (err) {
            console.error('Error during recalculation:', err);
            alert('Failed to complete recalculation.');
        } finally {
            loadingOverlay.classList.add('hidden');
            renderDashboard();
        }
    }, 100);
}

// ==========================================
// STRING FORMATTING UTILITIES
// ==========================================
function formatDuration(seconds) {
    const hrs = Math.floor(seconds / 3600);
    const mins = Math.floor((seconds % 3600) / 60);
    const secs = Math.floor(seconds % 60);

    if (hrs > 0) {
        return `${hrs}h ${mins}m ${secs}s`;
    }
    return `${mins}m ${secs}s`;
}

function formatPace(speedMPerS) {
    if (speedMPerS <= 0.5) return '--:--';
    const paceSecondsPerKm = 1000 / speedMPerS;
    const mins = Math.floor(paceSecondsPerKm / 60);
    const secs = Math.floor(paceSecondsPerKm % 60);
    return `${mins}:${secs.toString().padStart(2, '0')} /km`;
}

function formatSecondsToPace(secondsPerKm) {
    if (secondsPerKm === 0 || isNaN(secondsPerKm)) return '--:--';
    const mins = Math.floor(secondsPerKm / 60);
    const secs = Math.round(secondsPerKm % 60);
    return `${mins}:${secs.toString().padStart(2, '0')}`;
}
