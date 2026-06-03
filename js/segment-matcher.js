/**
 * VeloPulse Segment Matcher (segment-matcher.js)
 * Implements algorithms to define segments, match them against activities, and generate leaderboards.
 */

export const SegmentMatcher = {
    // Threshold in meters to detect if a point is close to the segment start/end
    MATCH_THRESHOLD_METERS: 35,

    /**
     * Calculates the distance in meters between two coordinates (lat/lon).
     */
    calculateDistance(lat1, lon1, lat2, lon2) {
        const R = 6371000; // Earth radius in meters
        const phi1 = lat1 * Math.PI / 180;
        const phi2 = lat2 * Math.PI / 180;
        const deltaPhi = (lat2 - lat1) * Math.PI / 180;
        const deltaLambda = (lon2 - lon1) * Math.PI / 180;

        const a = Math.sin(deltaPhi / 2) * Math.sin(deltaPhi / 2) +
                  Math.cos(phi1) * Math.cos(phi2) *
                  Math.sin(deltaLambda / 2) * Math.sin(deltaLambda / 2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

        return R * c;
    },

    /**
     * Checks if an activity completed a segment and returns all matches.
     * Supports multi-lap activities.
     * @param {object} activity - Parsed activity
     * @param {object} segment - Segment definition
     * @returns {Array} Array of traversal objects
     */
    matchSegment(activity, segment) {
        const points = activity.points;
        if (!points || points.length < 2) return [];

        const matches = [];
        let i = 0;

        while (i < points.length) {
            const pt = points[i];
            const distToStart = this.calculateDistance(pt.lat, pt.lon, segment.startCoord.lat, segment.startCoord.lon);

            // 1. Found a potential start entry point
            if (distToStart <= this.MATCH_THRESHOLD_METERS) {
                let bestStartIdx = i;
                let minStartDist = distToStart;

                // Scan forward briefly to find the absolute closest point to the start coordinates (finetuning)
                let j = i + 1;
                while (j < points.length && j < i + 10) {
                    const d = this.calculateDistance(points[j].lat, points[j].lon, segment.startCoord.lat, segment.startCoord.lon);
                    if (d < minStartDist) {
                        minStartDist = d;
                        bestStartIdx = j;
                    }
                    j++;
                }

                // 2. Search forward for the end coordinate
                let endMatchIdx = -1;
                let minEndDist = Infinity;

                // Define maximum distance we would allow to search for the end (3x segment distance or 15km)
                const maxSearchDist = Math.max(3000, segment.distance * 3.5);

                for (let k = bestStartIdx + 1; k < points.length; k++) {
                    const currentPt = points[k];
                    const accumulatedDist = currentPt.accumDist - points[bestStartIdx].accumDist;

                    if (accumulatedDist > maxSearchDist) {
                        break; // Exceeded reasonable segment distance, cancel this match
                    }

                    const distToEnd = this.calculateDistance(currentPt.lat, currentPt.lon, segment.endCoord.lat, segment.endCoord.lon);

                    if (distToEnd <= this.MATCH_THRESHOLD_METERS) {
                        if (distToEnd < minEndDist) {
                            minEndDist = distToEnd;
                            endMatchIdx = k;
                        }
                    }
                }

                // 3. We successfully matched both start and end!
                if (endMatchIdx !== -1) {
                    const startPt = points[bestStartIdx];
                    const endPt = points[endMatchIdx];
                    
                    const startTime = new Date(startPt.time);
                    const endTime = new Date(endPt.time);
                    const duration = (endTime - startTime) / 1000; // seconds

                    // Filter out zero-duration or reverse-direction loops
                    if (duration > 2) {
                        const dist = endPt.accumDist - startPt.accumDist;
                        const avgSpeed = dist / duration;

                        // Calculate average power, VAM, and elevation gain for the segment
                        let powerSum = 0;
                        let eleGain = 0;
                        const slice = points.slice(bestStartIdx, endMatchIdx + 1);
                        
                        slice.forEach((p, idx) => {
                            powerSum += p.power || 0;
                            if (idx > 0) {
                                const eDiff = p.ele - slice[idx - 1].ele;
                                if (eDiff > 0.2) eleGain += eDiff;
                            }
                        });

                        const avgPower = Math.round(powerSum / slice.length);
                        // VAM: meters climbed per hour = (eleGain / (seconds / 3600))
                        const vam = duration > 0 ? Math.round(eleGain / (duration / 3600)) : 0;

                        matches.push({
                            id: `match_${activity.id}_${bestStartIdx}_${endMatchIdx}`,
                            activityId: activity.id,
                            activityName: activity.name,
                            activityDate: activity.date,
                            sport: activity.sport,
                            duration, // seconds
                            distance: dist, // meters
                            avgSpeed, // m/s
                            avgPower, // Watts
                            eleGain, // meters
                            vam, // m/h
                            startIndex: bestStartIdx,
                            endIndex: endMatchIdx
                        });

                        // Resume search from the end index to prevent overlapping matches
                        i = endMatchIdx;
                        continue;
                    }
                }
            }
            i++;
        }

        return matches;
    },

    /**
     * Scans a single activity against a list of segments.
     */
    scanActivityForSegments(activity, segments) {
        const results = [];
        segments.forEach(segment => {
            const matches = this.matchSegment(activity, segment);
            if (matches.length > 0) {
                // If there are multiple matches in a single activity, take all
                matches.forEach(m => {
                    results.push({
                        segmentId: segment.id,
                        segmentName: segment.name,
                        segmentDist: segment.distance,
                        ...m
                    });
                });
            }
        });
        return results;
    },

    /**
     * Scans all activities for a specific segment to compile a leaderboard.
     */
    scanAllActivitiesForSegment(activities, segment) {
        const leaderboard = [];
        activities.forEach(activity => {
            const matches = this.matchSegment(activity, segment);
            matches.forEach(m => {
                leaderboard.push(m);
            });
        });
        // Sort leaderboard: fastest time first
        return leaderboard.sort((a, b) => a.duration - b.duration);
    },

    /**
     * Creates a new segment from an activity points range.
     * @param {string} name - Segment Name
     * @param {number} startIdx - Start index in points array
     * @param {number} endIdx - End index in points array
     * @param {Array} points - Activity points array
     */
    /**
     * Auto-detects sustained climbs within an activity.
     *
     * A climb is a maximal run of trackpoints whose elevation trends upward.
     * Short dips are tolerated (the run only ends when the elevation falls more
     * than `dropTolerance` below the running high point), which lets rolling
     * climbs be captured as one segment instead of many fragments.
     *
     * @param {Array} points - Activity trackpoints (need ele + accumDist)
     * @param {object} [opts]
     * @param {number} [opts.minGain=20]        - min net elevation gain (m)
     * @param {number} [opts.minDist=200]        - min horizontal length (m)
     * @param {number} [opts.minAvgGrade=0.03]   - min average gradient (fraction, 3%)
     * @param {number} [opts.dropTolerance=10]   - net drop from running max that ends a climb (m)
     * @returns {Array} climbs: { startIdx, endIdx, distance, elevGain, avgGrade, category }
     */
    detectClimbs(points, opts = {}) {
        const minGain = opts.minGain ?? 20;
        const minDist = opts.minDist ?? 200;
        const minAvgGrade = opts.minAvgGrade ?? 0.05; // 5% average gradient minimum
        const dropTolerance = opts.dropTolerance ?? 12;
        const mergeGap = opts.mergeGap ?? 200; // merge climbs separated by < this (m)

        const n = points ? points.length : 0;
        if (n < 3) return [];

        // Work on a smoothed elevation profile so GPS jitter doesn't fragment climbs.
        const ele = this.smoothElevation(points, 9);

        const raw = [];
        let i = 0;
        while (i < n - 1) {
            // Wait until the trace starts rising before opening a candidate climb
            if (ele[i + 1] - ele[i] <= 0) {
                i++;
                continue;
            }

            const startIdx = i;
            let maxEle = ele[i];
            let maxEleIdx = i;

            let j = i + 1;
            while (j < n) {
                if (ele[j] > maxEle) {
                    maxEle = ele[j];
                    maxEleIdx = j;
                }
                // Dropped too far below the running high point -> climb is over
                if (maxEle - ele[j] > dropTolerance) break;
                j++;
            }

            const endIdx = maxEleIdx;
            if (endIdx > startIdx) {
                raw.push({ startIdx, endIdx });
            }

            // Resume scanning just past the summit of this climb
            i = Math.max(endIdx + 1, startIdx + 1);
        }

        // Merge climbs separated only by a short descent/flat (keeps long passes whole)
        const merged = [];
        for (const c of raw) {
            const last = merged[merged.length - 1];
            if (last && (points[c.startIdx].accumDist - points[last.endIdx].accumDist) < mergeGap) {
                last.endIdx = c.endIdx;
            } else {
                merged.push({ ...c });
            }
        }

        // Score against thresholds (using smoothed elevation for gain)
        const climbs = [];
        for (const c of merged) {
            const distance = points[c.endIdx].accumDist - points[c.startIdx].accumDist;
            const elevGain = ele[c.endIdx] - ele[c.startIdx];
            const avgGrade = distance > 0 ? elevGain / distance : 0;

            if (elevGain >= minGain && distance >= minDist && avgGrade >= minAvgGrade) {
                climbs.push({
                    startIdx: c.startIdx,
                    endIdx: c.endIdx,
                    distance,
                    elevGain,
                    avgGrade,
                    maxGrade: this.maxGradeOverRange(points, ele, c.startIdx, c.endIdx, 40),
                    category: this.categorizeClimb(avgGrade)
                });
            }
        }
        return climbs;
    },

    /**
     * Steepest sustained gradient over a window (m) within an index range.
     * Windowing avoids GPS spikes producing absurd instantaneous gradients.
     */
    maxGradeOverRange(points, ele, startIdx, endIdx, windowMeters = 40) {
        let maxG = 0;
        for (let i = startIdx; i < endIdx; i++) {
            let j = i + 1;
            while (j <= endIdx && (points[j].accumDist - points[i].accumDist) < windowMeters) j++;
            if (j > endIdx) break;
            const run = points[j].accumDist - points[i].accumDist;
            if (run <= 0) continue;
            const g = (ele[j] - ele[i]) / run;
            if (g > maxG) maxG = g;
        }
        return maxG;
    },

    /**
     * Builds a compact elevation/gradient profile + map path for a climb range.
     * Down-samples to keep stored segments small. Distances are km from the climb start.
     */
    buildClimbProfile(points, ele, startIdx, endIdx, maxSamples = 200) {
        const total = endIdx - startIdx;
        const step = Math.max(1, Math.floor(total / maxSamples));
        const d0 = points[startIdx].accumDist;
        const profile = [];
        for (let i = startIdx; i <= endIdx; i += step) {
            let j = i + 1;
            while (j <= endIdx && (points[j].accumDist - points[i].accumDist) < 30) j++;
            const run = j <= endIdx ? points[j].accumDist - points[i].accumDist : 0;
            const grade = run > 0 ? (ele[j] - ele[i]) / run : 0;
            profile.push({
                lat: points[i].lat,
                lon: points[i].lon,
                ele: Math.round(ele[i]),
                dist: +((points[i].accumDist - d0) / 1000).toFixed(3), // km from start
                grade: +(grade * 100).toFixed(1)                        // %
            });
        }
        // Always include the exact summit point
        const last = points[endIdx];
        if (profile.length === 0 || profile[profile.length - 1].dist < +((last.accumDist - d0) / 1000).toFixed(3)) {
            profile.push({
                lat: last.lat, lon: last.lon, ele: Math.round(ele[endIdx]),
                dist: +((last.accumDist - d0) / 1000).toFixed(3), grade: 0
            });
        }
        return profile;
    },

    /**
     * Centered moving-average of point elevations. Returns a number[] aligned to points.
     */
    smoothElevation(points, window = 9) {
        const n = points.length;
        const half = Math.floor(window / 2);
        const out = new Array(n);
        for (let i = 0; i < n; i++) {
            let sum = 0, count = 0;
            for (let k = -half; k <= half; k++) {
                const idx = i + k;
                if (idx >= 0 && idx < n) { sum += points[idx].ele; count++; }
            }
            out[i] = count > 0 ? sum / count : points[i].ele;
        }
        return out;
    },

    /**
     * Labels a climb by its average gradient (recreational-friendly buckets).
     */
    categorizeClimb(avgGrade) {
        const g = avgGrade * 100;
        if (g >= 10) return 'HC · Brutal';
        if (g >= 8) return 'Cat 1 · Steep';
        if (g >= 6) return 'Cat 2 · Hard';
        if (g >= 4) return 'Cat 3 · Moderate';
        return 'Cat 4 · Gentle';
    },

    /**
     * Builds a saveable segment object from a detected climb range.
     */
    createClimbSegment(climb, points) {
        const startPt = points[climb.startIdx];
        const endPt = points[climb.endIdx];
        const km = (startPt.accumDist / 1000).toFixed(1);
        const gradePct = (climb.avgGrade * 100).toFixed(1);

        // Smoothed elevation -> stable profile + map path stored with the climb
        const ele = this.smoothElevation(points, 9);
        const maxGrade = climb.maxGrade != null
            ? climb.maxGrade
            : this.maxGradeOverRange(points, ele, climb.startIdx, climb.endIdx, 40);
        const profile = this.buildClimbProfile(points, ele, climb.startIdx, climb.endIdx);

        return {
            id: `seg_climb_${Date.now()}_${climb.startIdx}`,
            name: `Climb @ ${km} km · ${gradePct}% · ${Math.round(climb.elevGain)}m`,
            startCoord: { lat: startPt.lat, lon: startPt.lon },
            endCoord: { lat: endPt.lat, lon: endPt.lon },
            distance: Math.round(climb.distance),
            createdFromActivity: true,
            isClimb: true,
            category: climb.category,
            avgGrade: climb.avgGrade,        // fraction
            maxGrade: maxGrade,              // fraction
            elevGain: Math.round(climb.elevGain),
            profile                          // [{lat,lon,ele,dist(km),grade(%)}]
        };
    },

    createSegmentFromActivity(name, startIdx, endIdx, points) {
        if (startIdx >= endIdx || startIdx < 0 || endIdx >= points.length) {
            throw new Error('Invalid start or end indices for segment creation.');
        }

        const startPt = points[startIdx];
        const endPt = points[endIdx];
        const distance = endPt.accumDist - startPt.accumDist;

        // Store an altitude/gradient profile + map path, just like detected climbs,
        // so manually-built segments also show an elevation profile.
        const ele = this.smoothElevation(points, 9);
        const elevGain = Math.max(0, ele[endIdx] - ele[startIdx]);
        const avgGrade = distance > 0 ? elevGain / distance : 0;
        const maxGrade = this.maxGradeOverRange(points, ele, startIdx, endIdx, 40);
        const profile = this.buildClimbProfile(points, ele, startIdx, endIdx);

        return {
            id: `seg_${Date.now()}`,
            name: name || `Segment - ${Math.round(distance)}m`,
            startCoord: { lat: startPt.lat, lon: startPt.lon },
            endCoord: { lat: endPt.lat, lon: endPt.lon },
            distance: Math.round(distance),
            createdFromActivity: true,
            avgGrade,                // fraction
            maxGrade,                // fraction
            elevGain: Math.round(elevGain),
            profile                  // [{lat,lon,ele,dist(km),grade(%)}]
        };
    }
};
