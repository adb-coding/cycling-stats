/**
 * VeloPulse Power Estimator (power-estimator.js)
 * Implements physics equations for estimating power from speed, elevation change, and mass.
 */

export const PowerEstimator = {
    // Standard physics constants
    GRAVITY: 9.80665, // m/s^2
    AIR_DENSITY: 1.204, // kg/m^3 at 20°C and sea level

    /**
     * Estimates power (Watts) for a single trackpoint.
     * @param {number} speed - Speed in m/s
     * @param {number} slope - Slope as a fraction (e.g. 0.05 for 5%)
     * @param {object} settings - Settings object with weights and coefficients
     * @param {string} sport - 'cycling' or 'running'
     * @returns {number} Estimated power in Watts
     */
    estimatePointPower(speed, slope, settings, sport = 'cycling') {
        if (speed <= 0.1) return 0;

        const riderMass = Number(settings.riderWeight);
        const bikeMass = Number(settings.bikeWeight);
        const totalMass = riderMass + (sport === 'cycling' ? bikeMass : 0);

        if (sport === 'running') {
            // Running power estimation (metabolic -> mechanical conversion)
            // Flat running requires ~1.04 W per kg per m/s.
            // Climbing increases energy requirement significantly.
            const flatCost = 1.04;
            const slopeCost = slope > 0 ? slope * 10.0 : slope * 5.0; // steeper climbing = much harder, descending = slightly easier but still active
            const costFactor = Math.max(0.2, flatCost + slopeCost);
            const runningPower = totalMass * speed * costFactor;
            return Math.round(runningPower);
        } else {
            // Cycling power estimation (standard physics model)
            // 1. Gravity resistance power: P_grav = m * g * sin(theta) * v
            // slope = tan(theta). For typical cycling slopes, sin(theta) is extremely close to slope.
            const theta = Math.atan(slope);
            const sinTheta = Math.sin(theta);
            const cosTheta = Math.cos(theta);
            
            const pGravity = totalMass * this.GRAVITY * sinTheta * speed;

            // 2. Aerodynamic drag power: P_drag = 0.5 * CdA * rho * v^3
            const CdA = Number(settings.dragArea);
            const pDrag = 0.5 * CdA * this.AIR_DENSITY * Math.pow(speed, 3);

            // 3. Rolling resistance power: P_roll = Crr * m * g * cos(theta) * v
            const Crr = Number(settings.rollingCoeff);
            const pRolling = Crr * totalMass * this.GRAVITY * cosTheta * speed;

            // 4. Sum up raw mechanical power at the wheel
            const pWheel = pGravity + pDrag + pRolling;

            // 5. Account for drivetrain losses (divide by efficiency)
            const eta = Number(settings.drivetrainEff);
            const pRider = pWheel / eta;

            // Cyclists cannot produce negative power (freewheeling downhill)
            return Math.max(0, Math.round(pRider));
        }
    },

    /**
     * Smoothes elevation and speed values in the points array using a moving average filter,
     * then computes power for each point and updates activity statistics.
     * @param {Array} points - Array of trackpoints [{lat, lon, ele, time, dist}]
     * @param {object} settings - Settings object
     * @param {string} sport - 'cycling' or 'running'
     * @returns {object} { smoothedPoints, avgPower, maxPower, energy }
     */
    processPointsAndEstimatePower(points, settings, sport = 'cycling') {
        if (points.length === 0) {
            return { points: [], avgPower: 0, maxPower: 0, energy: 0 };
        }

        // 1. Smoothing Window Size
        // Elevation can be extremely noisy. A window of 15 points (7 on each side) provides excellent smoothing.
        const windowSize = 15;
        const halfWindow = Math.floor(windowSize / 2);

        // Create smoothed copies of elevation and recalculate speeds and grades
        const smoothedPoints = points.map((p, index) => {
            // Smooth elevation
            let eleSum = 0;
            let count = 0;
            for (let i = -halfWindow; i <= halfWindow; i++) {
                const targetIndex = index + i;
                if (targetIndex >= 0 && targetIndex < points.length) {
                    eleSum += points[targetIndex].ele;
                    count++;
                }
            }
            const smoothedEle = count > 0 ? eleSum / count : p.ele;

            return {
                ...p,
                ele: smoothedEle // Replace with smoothed elevation
            };
        });

        // 2. Recalculate distance delta, speed, and grade using smoothed elevations
        for (let i = 0; i < smoothedPoints.length; i++) {
            const current = smoothedPoints[i];
            
            if (i === 0) {
                current.accumDist = 0;
                current.speed = 0;
                current.slope = 0;
                current.timeDiff = 0;
                continue;
            }

            const prev = smoothedPoints[i - 1];

            // Distance in meters using Haversine
            const distDiff = this.calculateHaversineDistance(prev.lat, prev.lon, current.lat, current.lon);
            current.accumDist = prev.accumDist + distDiff;

            // Time difference in seconds
            const timeDiff = (new Date(current.time) - new Date(prev.time)) / 1000;
            current.timeDiff = timeDiff;

            // Speed in m/s (smoothed slightly by averaging with previous or capping extremes)
            let rawSpeed = timeDiff > 0 ? distDiff / timeDiff : 0;
            
            // Speed anomaly filter (GPS teleportation spikes)
            if (rawSpeed > 35) { // Cap speed at 126 km/h (extremely high for cycling)
                rawSpeed = prev.speed || 0;
            }
            current.speed = rawSpeed;

            // Slope (rise / run)
            const eleDiff = current.ele - prev.ele;
            current.slope = distDiff > 0.5 ? eleDiff / distDiff : 0;
            // Cap unrealistic slopes (slopes above 35% or below -35% are usually GPS errors)
            current.slope = Math.max(-0.35, Math.min(0.35, current.slope));
        }

        // Apply a secondary moving average smooth on Speed to make chart rendering elegant
        const speedWindow = 5;
        const speedHalf = Math.floor(speedWindow / 2);
        for (let i = 0; i < smoothedPoints.length; i++) {
            let speedSum = 0;
            let count = 0;
            for (let w = -speedHalf; w <= speedHalf; w++) {
                const idx = i + w;
                if (idx >= 0 && idx < smoothedPoints.length) {
                    speedSum += smoothedPoints[idx].speed;
                    count++;
                }
            }
            smoothedPoints[i].speed = count > 0 ? speedSum / count : smoothedPoints[i].speed;
        }

        // 3. Compute Power for each point and aggregate statistics
        let powerSum = 0;
        let movingPowerSum = 0;
        let movingPointCount = 0;
        let maxPower = 0;
        let totalEnergyJoules = 0; // Cumulative mechanical work in Joules (W * s)

        smoothedPoints.forEach((p, idx) => {
            const power = this.estimatePointPower(p.speed, p.slope, settings, sport);
            p.power = power;

            if (power > maxPower) maxPower = power;

            // Aggregate metrics
            if (p.speed > 0.5) { // Active moving threshold (1.8 km/h)
                movingPowerSum += power;
                movingPointCount++;
            }
            powerSum += power;

            // Energy = Power * Time (W * s)
            if (idx > 0) {
                totalEnergyJoules += power * p.timeDiff;
            }
        });

        // Smooth power over a small window for nice looking graphs too
        const powerWindow = 7;
        const powerHalf = Math.floor(powerWindow / 2);
        for (let i = 0; i < smoothedPoints.length; i++) {
            let pSum = 0;
            let count = 0;
            for (let w = -powerHalf; w <= powerHalf; w++) {
                const idx = i + w;
                if (idx >= 0 && idx < smoothedPoints.length) {
                    pSum += smoothedPoints[idx].power;
                    count++;
                }
            }
            smoothedPoints[i].power = count > 0 ? Math.round(pSum / count) : smoothedPoints[i].power;
        }

        const avgPower = movingPointCount > 0 ? Math.round(movingPowerSum / movingPointCount) : 0;
        // Energy in kJ = Joules / 1000
        const energyKj = Math.round(totalEnergyJoules / 1000);

        return {
            points: smoothedPoints,
            avgPower,
            maxPower,
            energy: energyKj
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
