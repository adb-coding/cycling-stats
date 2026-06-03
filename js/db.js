/**
 * VeloPulse Database Manager (db.js)
 * Handles IndexedDB persistence for settings, segments, and activities.
 * Provides a synchronous in-memory cache for fast UI updates.
 */

const DB_NAME = 'VeloPulseDB';
const DB_VERSION = 1;

const STORES = {
    ACTIVITIES: 'activities',
    SEGMENTS: 'segments',
    SETTINGS: 'settings'
};

const DEFAULT_SETTINGS = {
    riderWeight: 75,       // kg
    bikeWeight: 10,        // kg
    dragArea: 0.32,        // CdA (Cd * A)
    rollingCoeff: 0.005,   // Crr
    drivetrainEff: 0.95,   // eta (95%)
    defaultSport: 'cycling',
    ftp: 220               // Functional Threshold Power (W) — used for power zones
};

// In-memory cache for synchronous access by app.js
let memoryCache = {
    settings: { ...DEFAULT_SETTINGS },
    activities: [],
    segments: []
};

let dbInstance = null;

function openDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);
        request.onupgradeneeded = (e) => {
            const db = e.target.result;
            if (!db.objectStoreNames.contains(STORES.ACTIVITIES)) db.createObjectStore(STORES.ACTIVITIES, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(STORES.SEGMENTS)) db.createObjectStore(STORES.SEGMENTS, { keyPath: 'id' });
            if (!db.objectStoreNames.contains(STORES.SETTINGS)) db.createObjectStore(STORES.SETTINGS, { keyPath: 'id' });
        };
        request.onsuccess = () => {
            dbInstance = request.result;
            resolve(dbInstance);
        };
        request.onerror = () => reject(request.error);
    });
}

function getAll(storeName) {
    return new Promise((resolve, reject) => {
        if (!dbInstance) return resolve([]);
        const tx = dbInstance.transaction(storeName, 'readonly');
        const store = tx.objectStore(storeName);
        const request = store.getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}

function put(storeName, item) {
    return new Promise((resolve, reject) => {
        if (!dbInstance) return resolve();
        const tx = dbInstance.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const request = store.put(item);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });
}

function remove(storeName, id) {
    return new Promise((resolve, reject) => {
        if (!dbInstance) return resolve();
        const tx = dbInstance.transaction(storeName, 'readwrite');
        const store = tx.objectStore(storeName);
        const request = store.delete(id);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
    });
}

export const DB = {
    async init() {
        try {
            await openDB();
            
            // Load settings
            const settingsArr = await getAll(STORES.SETTINGS);
            if (settingsArr.length > 0) {
                memoryCache.settings = { ...DEFAULT_SETTINGS, ...settingsArr[0] };
            } else {
                memoryCache.settings = { ...DEFAULT_SETTINGS, id: 'main' };
                await put(STORES.SETTINGS, memoryCache.settings);
            }

            // Load activities and sort them
            const acts = await getAll(STORES.ACTIVITIES);
            memoryCache.activities = acts.sort((a, b) => new Date(b.date) - new Date(a.date));

            // Load segments
            const segs = await getAll(STORES.SEGMENTS);
            if (segs.length === 0) {
                memoryCache.segments = this.getDefaultSegments();
                for (const seg of memoryCache.segments) {
                    await put(STORES.SEGMENTS, seg);
                }
            } else {
                memoryCache.segments = segs;
            }
        } catch (err) {
            console.error('Failed to initialize IndexedDB, falling back to empty state', err);
        }
    },

    // --- SETTINGS ---
    getSettings() {
        return memoryCache.settings;
    },

    saveSettings(settings) {
        settings.id = 'main';
        memoryCache.settings = settings;
        put(STORES.SETTINGS, settings).catch(console.error);
    },

    // --- ACTIVITIES ---
    getActivities() {
        return memoryCache.activities;
    },

    getActivity(id) {
        return memoryCache.activities.find(a => a.id === id) || null;
    },

    saveActivity(activity) {
        // Remove existing if it's an update, then prepend
        const filtered = memoryCache.activities.filter(a => a.id !== activity.id);
        filtered.unshift(activity); // Newest first
        memoryCache.activities = filtered;
        
        // Asynchronously save to IndexedDB
        put(STORES.ACTIVITIES, activity).catch(e => {
            console.error('IndexedDB save failed', e);
            alert('Failed to save activity to local database.');
        });
        return true;
    },

    deleteActivity(id) {
        memoryCache.activities = memoryCache.activities.filter(a => a.id !== id);
        remove(STORES.ACTIVITIES, id).catch(console.error);
    },

    clearAllActivities() {
        memoryCache.activities = [];
    },

    // --- SEGMENTS ---
    getSegments() {
        return memoryCache.segments;
    },

    saveSegment(segment) {
        const filtered = memoryCache.segments.filter(s => s.id !== segment.id);
        filtered.push(segment);
        memoryCache.segments = filtered;
        put(STORES.SEGMENTS, segment).catch(console.error);
    },

    deleteSegment(id) {
        memoryCache.segments = memoryCache.segments.filter(s => s.id !== id);
        remove(STORES.SEGMENTS, id).catch(console.error);
    },

    // Default Segments to seed the system
    getDefaultSegments() {
        return [
            {
                id: 'seg_sample_climb',
                name: 'Sample Hill Climb (Golden Gate)',
                startCoord: { lat: 37.8105, lon: -122.4771 },
                endCoord: { lat: 37.8285, lon: -122.4862 },
                distance: 2300,
                isSample: true
            }
        ];
    }
};
