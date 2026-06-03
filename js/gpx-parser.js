/**
 * VeloPulse GPX Parser (gpx-parser.js)
 * Parses GPX XML files into structured JavaScript objects and extracts core metrics.
 */

export const GPXParser = {
    /**
     * Parses a GPX XML string.
     * @param {string} gpxText - Raw XML text from GPX file
     * @returns {object} Parsed activity object
     */
    parse(gpxText) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(gpxText, 'text/xml');

        // Check for XML parsing errors
        const parseError = xmlDoc.getElementsByTagName('parsererror');
        if (parseError.length > 0) {
            throw new Error('Invalid GPX XML format');
        }

        // 1. Extract Activity Name
        let name = 'Activity';
        const trkNameNode = xmlDoc.querySelector('trk > name');
        const metaNameNode = xmlDoc.querySelector('metadata > name');
        if (trkNameNode && trkNameNode.textContent) {
            name = trkNameNode.textContent.trim();
        } else if (metaNameNode && metaNameNode.textContent) {
            name = metaNameNode.textContent.trim();
        }

        // 2. Extract Trackpoints
        const trkpts = xmlDoc.getElementsByTagName('trkpt');
        if (trkpts.length === 0) {
            throw new Error('No trackpoints found in GPX file');
        }

        const points = [];
        let missingTimestamps = false;
        let missingElevation = false;
        let hasHeartRate = false;

        const now = new Date();

        for (let i = 0; i < trkpts.length; i++) {
            const pt = trkpts[i];
            const lat = parseFloat(pt.getAttribute('lat'));
            const lon = parseFloat(pt.getAttribute('lon'));
            
            if (isNaN(lat) || isNaN(lon)) continue;

            // Extract elevation
            const eleNode = pt.getElementsByTagName('ele')[0];
            let ele = 0;
            if (eleNode && eleNode.textContent) {
                ele = parseFloat(eleNode.textContent);
            } else {
                missingElevation = true;
            }

            // Extract time
            const timeNode = pt.getElementsByTagName('time')[0];
            let time = null;
            if (timeNode && timeNode.textContent) {
                time = timeNode.textContent;
            } else {
                missingTimestamps = true;
                // Synthesize timestamps: assume 1-second intervals starting from current time
                const synthTime = new Date(now.getTime() + i * 1000);
                time = synthTime.toISOString();
            }

            // Extract heart rate from GPX extensions (namespace-agnostic).
            // Handles <gpxtpx:hr>, <ns3:hr>, <hr>, etc. by matching localName.
            let hr = null;
            const descendants = pt.getElementsByTagName('*');
            for (let d = 0; d < descendants.length; d++) {
                if (descendants[d].localName === 'hr' && descendants[d].textContent) {
                    const parsed = parseInt(descendants[d].textContent, 10);
                    if (!isNaN(parsed) && parsed > 0) {
                        hr = parsed;
                        hasHeartRate = true;
                    }
                    break;
                }
            }

            points.push({ lat, lon, ele, time, hr });
        }

        if (points.length < 2) {
            throw new Error('Activity must have at least 2 valid coordinates');
        }

        // 3. Compute Basic Metrics (First Pass before Smoothing & Power Estimation)
        let totalDistance = 0;
        let movingTime = 0;
        let elevationGain = 0;
        let maxSpeed = 0;

        const startTime = new Date(points[0].time);
        const endTime = new Date(points[points.length - 1].time);
        const elapsedTime = (endTime - startTime) / 1000; // in seconds

        // If activity name is still generic, name it based on time of day
        if (name === 'Activity' || name === '') {
            const hours = startTime.getHours();
            let timeOfDay = 'Morning';
            if (hours >= 11 && hours < 14) timeOfDay = 'Midday';
            else if (hours >= 14 && hours < 17) timeOfDay = 'Afternoon';
            else if (hours >= 17 && hours < 21) timeOfDay = 'Evening';
            else if (hours >= 21 || hours < 5) timeOfDay = 'Night';
            
            name = `${timeOfDay} Activity`;
        }

        // First pass calculation of raw distances and speeds
        for (let i = 0; i < points.length; i++) {
            const current = points[i];
            
            if (i === 0) {
                current.accumDist = 0;
                current.speed = 0;
                current.slope = 0;
                current.timeDiff = 0;
                continue;
            }

            const prev = points[i - 1];

            // Distance in meters using Haversine
            const distDiff = this.calculateHaversineDistance(prev.lat, prev.lon, current.lat, current.lon);
            current.accumDist = prev.accumDist + distDiff;
            totalDistance += distDiff;

            // Time difference in seconds
            const timeDiff = (new Date(current.time) - new Date(prev.time)) / 1000;
            current.timeDiff = timeDiff;

            // Speed in m/s
            const speed = timeDiff > 0 ? distDiff / timeDiff : 0;
            current.speed = speed;
            if (speed > maxSpeed && speed < 35) { // Cap at 35 m/s (~126 km/h) to filter out GPS jumps
                maxSpeed = speed;
            }

            // Elevation change (thresholded to prevent noise integration)
            const eleDiff = current.ele - prev.ele;
            if (eleDiff > 0.3) { // Only count elevation gains > 30cm to avoid GPS micro-jitter
                elevationGain += eleDiff;
            }

            // Slope
            current.slope = distDiff > 0.5 ? eleDiff / distDiff : 0;

            // Moving time sum: count points where speed > 0.5 m/s (1.8 km/h)
            if (speed > 0.5) {
                movingTime += timeDiff;
            }
        }

        // If moving time is 0 (due to synthesized timestamps or static activity), fallback to elapsed time
        if (movingTime === 0) {
            movingTime = elapsedTime || points.length;
        }

        const avgSpeed = totalDistance / movingTime;

        // Auto-detect sport based on average and max speeds
        // If avg speed > 6.0 m/s (~21.6 km/h) or max speed > 9.5 m/s (~34 km/h), it's highly likely Cycling.
        // Otherwise, if speeds are low, let's look at user's default sport or default to Cycling but flag as configurable.
        let sport = 'cycling';
        if (avgSpeed < 4.5 && maxSpeed < 8.0) {
            sport = 'running'; // Lower speed profile, assume Running
        }

        return {
            id: 'act_' + Date.now() + '_' + Math.floor(Math.random() * 1000),
            name,
            date: points[0].time,
            distance: totalDistance, // meters
            duration: movingTime, // seconds (moving time)
            elapsedTime, // seconds (total time)
            elevationGain, // meters
            avgSpeed, // m/s
            maxSpeed, // m/s
            points,
            sport,
            hasHeartRate,
            missingElevation,
            missingTimestamps
        };
    },

    /**
     * Calculates distance between two points using the Haversine formula.
     * Returns distance in meters.
     */
    calculateHaversineDistance(lat1, lon1, lat2, lon2) {
        const R = 6371e3; // metres
        const phi1 = lat1 * Math.PI/180;
        const phi2 = lat2 * Math.PI/180;
        const deltaPhi = (lat2-lat1) * Math.PI/180;
        const deltaLambda = (lon2-lon1) * Math.PI/180;

        const a = Math.sin(deltaPhi/2) * Math.sin(deltaPhi/2) +
                  Math.cos(phi1) * Math.cos(phi2) *
                  Math.sin(deltaLambda/2) * Math.sin(deltaLambda/2);
        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));

        return R * c; // in meters
    }
};
