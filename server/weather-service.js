#!/usr/bin/env node

const https = require('https');
const fs = require('fs');
const path = require('path');
const config = require('./config');
const { localDateIso } = require('./local-date');

/**
 * Weather Service Module using Open-Meteo API
 * Fetches weather data with caching and error handling
 */

/** Open-Meteo local ISO time ("2026-10-16T07:08") -> "7:08 AM". */
function formatClockTime(localIso) {
    const match = /T(\d{2}):(\d{2})/.exec(localIso);
    if (!match) return null;
    const hour = Number(match[1]);
    return `${hour % 12 || 12}:${match[2]} ${hour < 12 ? 'AM' : 'PM'}`;
}

/** A finite number, or a non-blank numeric string as a number; else null. */
function finiteOrNull(value) {
    if (typeof value === 'string') {
        if (value.trim() === '') return null;
        value = Number(value);
    }
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/** Math.round of a finite number (or numeric string); null when missing or bad. */
function roundedOrNull(value) {
    const n = finiteOrNull(value);
    return n === null ? null : Math.round(n);
}

/** arr[i] when arr is an array, else undefined (a missing Open-Meteo series). */
function at(arr, i) {
    return Array.isArray(arr) ? arr[i] : undefined;
}

class WeatherService {
    constructor(options = {}) {
        this.latitude = options.latitude || config.LATITUDE;
        this.longitude = options.longitude || config.LONGITUDE;
        this.timezone = options.timezone || config.TIMEZONE;
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache');
        this.cacheTimeout = options.cacheTimeout || 30 * 60 * 1000; // 30 minutes
        this.requestTimeout = options.requestTimeout || 15000; // 15 seconds
        this.mockData = options.mockData || false;

        // The cache folder is created on first write (ensureCacheDir), not here,
        // so constructing a service touches nothing on disk.

        // WMO Weather interpretation codes
        this.weatherCodes = {
            0: { description: 'Clear sky', icon: 'clear' },
            1: { description: 'Mainly clear', icon: 'mostly-clear' },
            2: { description: 'Partly cloudy', icon: 'partly-cloudy' },
            3: { description: 'Overcast', icon: 'cloudy' },
            45: { description: 'Fog', icon: 'fog' },
            48: { description: 'Depositing rime fog', icon: 'fog' },
            51: { description: 'Light drizzle', icon: 'drizzle' },
            53: { description: 'Moderate drizzle', icon: 'drizzle' },
            55: { description: 'Dense drizzle', icon: 'drizzle' },
            56: { description: 'Light freezing drizzle', icon: 'freezing-drizzle' },
            57: { description: 'Dense freezing drizzle', icon: 'freezing-drizzle' },
            61: { description: 'Slight rain', icon: 'rain' },
            63: { description: 'Moderate rain', icon: 'rain' },
            65: { description: 'Heavy rain', icon: 'heavy-rain' },
            66: { description: 'Light freezing rain', icon: 'freezing-rain' },
            67: { description: 'Heavy freezing rain', icon: 'freezing-rain' },
            71: { description: 'Slight snow', icon: 'snow' },
            73: { description: 'Moderate snow', icon: 'snow' },
            75: { description: 'Heavy snow', icon: 'heavy-snow' },
            77: { description: 'Snow grains', icon: 'snow' },
            80: { description: 'Slight rain showers', icon: 'showers' },
            81: { description: 'Moderate rain showers', icon: 'showers' },
            82: { description: 'Violent rain showers', icon: 'heavy-showers' },
            85: { description: 'Slight snow showers', icon: 'snow-showers' },
            86: { description: 'Heavy snow showers', icon: 'snow-showers' },
            95: { description: 'Thunderstorm', icon: 'thunderstorm' },
            96: { description: 'Thunderstorm with slight hail', icon: 'thunderstorm-hail' },
            99: { description: 'Thunderstorm with heavy hail', icon: 'thunderstorm-hail' }
        };
    }

    /**
     * Get weather interpretation from WMO code
     */
    getWeatherInfo(weatherCode) {
        return this.weatherCodes[weatherCode] || {
            description: 'Unknown',
            icon: 'unknown'
        };
    }

    /** Create the cache folder right before a write; constructors never do. */
    ensureCacheDir() {
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    /**
     * Get cache file path for weather data
     */
    getCacheFilePath() {
        return path.join(this.cacheDir, 'weather_cache.json');
    }

    /**
     * Check if cached data is still valid
     */
    isCacheValid() {
        const cacheFile = this.getCacheFilePath();

        if (!fs.existsSync(cacheFile)) {
            return false;
        }

        try {
            const stats = fs.statSync(cacheFile);
            const age = Date.now() - stats.mtime.getTime();
            return age < this.cacheTimeout;
        } catch (error) {
            return false;
        }
    }

    /**
     * Load cached weather data
     */
    loadCachedData() {
        const cacheFile = this.getCacheFilePath();

        try {
            const data = fs.readFileSync(cacheFile, 'utf8');
            return JSON.parse(data);
        } catch (error) {
            return null;
        }
    }

    /**
     * Save weather data to cache
     */
    saveCachedData(data) {
        const cacheFile = this.getCacheFilePath();

        try {
            this.ensureCacheDir();
            fs.writeFileSync(cacheFile, JSON.stringify(data, null, 2));
            return true;
        } catch (error) {
            console.warn('Failed to save weather cache:', error.message);
            return false;
        }
    }

    /**
     * Generate mock weather data for testing
     */
    getMockWeatherData() {
        const mockData = {
            current: {
                time: new Date().toISOString(),
                temperature_2m: 72.5,
                relative_humidity_2m: 65,
                weather_code: 2,
                wind_speed_10m: 8.5
            },
            daily: {
                time: [
                    localDateIso(new Date(), this.timezone),
                    localDateIso(new Date(Date.now() + 24 * 60 * 60 * 1000), this.timezone),
                    localDateIso(new Date(Date.now() + 48 * 60 * 60 * 1000), this.timezone)
                ],
                weather_code: [2, 61, 1],
                temperature_2m_max: [77.2, 67.6, 79.3],
                temperature_2m_min: [65.1, 61.2, 67.5],
                sunrise: ['T07:06', 'T07:07', 'T07:08'].map((t, i) =>
                    localDateIso(new Date(Date.now() + i * 24 * 60 * 60 * 1000), this.timezone) + t)
            },
            _source: 'mock',
            _timestamp: Date.now()
        };

        return Promise.resolve(mockData);
    }

    /**
     * Fetch weather data from Open-Meteo API
     */
    async fetchWeatherData() {
        const url = `https://api.open-meteo.com/v1/forecast?` +
            `latitude=${this.latitude}&` +
            `longitude=${this.longitude}&` +
            `current=temperature_2m,relative_humidity_2m,weather_code,wind_speed_10m&` +
            `daily=weather_code,temperature_2m_max,temperature_2m_min,sunrise&` +
            `timezone=${encodeURIComponent(this.timezone)}&` +
            `temperature_unit=fahrenheit&` +
            `wind_speed_unit=mph&` +
            `forecast_days=5`;

        const weatherData = await this.httpGetJson(url);
        this.checkWeatherBody(weatherData);
        weatherData._source = 'api';
        weatherData._timestamp = Date.now();
        return weatherData;
    }

    /**
     * Throw unless a parsed reply is usable weather: an object with a `current`
     * object. Open-Meteo reports bad parameters as a 200 reply such as
     * {"error":true,"reason":"..."}; without this check that body would be
     * cached over good data. A missing `daily` or a missing field inside
     * `current` is fine (the formatter shows placeholders for them).
     */
    checkWeatherBody(body) {
        const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
        if (!isObject(body) || !isObject(body.current)) {
            throw new Error('Weather API returned no current block');
        }
    }

    /**
     * GET a URL and resolve its parsed JSON body (no source/timestamp yet).
     */
    httpGetJson(url) {
        return new Promise((resolve, reject) => {
            const req = https.get(url, { timeout: this.requestTimeout }, (res) => {
                // Non-200 bodies are HTML/error JSON — fail as a typed error,
                // not a JSON parse error
                if (res.statusCode !== 200) {
                    res.resume(); // drain so the socket is freed
                    reject(new Error(`Weather API returned HTTP ${res.statusCode}`));
                    return;
                }

                let data = '';

                res.on('data', (chunk) => {
                    data += chunk;
                });

                res.on('end', () => {
                    try {
                        resolve(JSON.parse(data));
                    } catch (error) {
                        reject(new Error(`Failed to parse weather data: ${error.message}`));
                    }
                });
            });

            // A hung socket would otherwise stall dashboard rendering forever
            req.on('timeout', () => {
                req.destroy(new Error(`Weather API request timed out after ${this.requestTimeout}ms`));
            });

            req.on('error', (error) => {
                reject(new Error(`Failed to fetch weather data: ${error.message}`));
            });
        });
    }

    /**
     * Get weather data with caching
     */
    async getWeatherData() {
        // Use mock data if enabled
        if (this.mockData) {
            return this.getMockWeatherData();
        }

        // Check cache first
        if (this.isCacheValid()) {
            const cachedData = this.loadCachedData();
            if (cachedData) {
                cachedData._source = 'cache';
                return cachedData;
            }
        }

        try {
            // Fetch fresh data
            const weatherData = await this.fetchWeatherData();

            // Save to cache
            this.saveCachedData(weatherData);

            return weatherData;
        } catch (error) {
            console.warn(`Weather API error: ${error.message}`);

            // Try to return cached data even if expired
            const cachedData = this.loadCachedData();
            if (cachedData) {
                cachedData._source = 'cache_expired';
                return cachedData;
            }

            // Last resort: return mock data
            const mockData = await this.getMockWeatherData();
            mockData._source = 'mock_fallback';
            mockData._error = error.message;
            return mockData;
        }
    }

    /**
     * Format weather data for dashboard display
     */
    formatWeatherForDashboard(weatherData, now = new Date()) {
        if (!weatherData || !weatherData.current) {
            return {
                current: {
                    temperature: 'N/A',
                    condition: 'Unknown',
                    humidity: 'N/A',
                    windSpeed: 'N/A',
                    icon: 'unknown'
                },
                forecast: [],
                source: 'error'
            };
        }

        const current = weatherData.current;
        const currentWeatherInfo = this.getWeatherInfo(current.weather_code);

        // A missing or non-numeric field reads "N/A" (as the error shape does),
        // never "NaN°F" or "undefined%".
        const temp = roundedOrNull(current.temperature_2m);
        const humidity = finiteOrNull(current.relative_humidity_2m);
        const wind = roundedOrNull(current.wind_speed_10m);

        const formatted = {
            current: {
                temperature: temp === null ? 'N/A' : `${temp}°F`,
                condition: currentWeatherInfo.description,
                humidity: humidity === null ? 'N/A' : `${humidity}%`,
                windSpeed: wind === null ? 'N/A' : `${wind} mph`,
                icon: currentWeatherInfo.icon
            },
            forecast: [],
            source: weatherData._source || 'unknown',
            lastUpdate: new Date(weatherData._timestamp || Date.now()).toLocaleTimeString()
        };

        // Format daily forecast (skip today and past dates, show future only).
        // `days` keeps every day including today, keyed by local date, for
        // screens that need a specific day (the night screen's "tomorrow").
        formatted.days = [];
        if (weatherData.daily && Array.isArray(weatherData.daily.time)) {
            const daily = weatherData.daily;
            const today = localDateIso(now, this.timezone);
            for (let i = 0; i < daily.time.length; i++) {
                if (typeof daily.time[i] !== 'string') continue; // bad date: skip the day

                // A missing code reads Unknown; a missing high/low reads '--°'.
                const forecastWeatherInfo = this.getWeatherInfo(at(daily.weather_code, i));
                const sunrise = at(daily.sunrise, i);
                const high = roundedOrNull(at(daily.temperature_2m_max, i));
                const low = roundedOrNull(at(daily.temperature_2m_min, i));
                const highTemp = high === null ? '--°' : `${high}°`;
                const lowTemp = low === null ? '--°' : `${low}°`;

                formatted.days.push({
                    isoDate: daily.time[i],
                    condition: forecastWeatherInfo.description,
                    highTemp,
                    lowTemp,
                    sunrise: sunrise ? formatClockTime(sunrise) : null
                });

                if (daily.time[i] <= today) continue;
                if (formatted.forecast.length >= 3) continue;

                formatted.forecast.push({
                    date: new Date(daily.time[i] + 'T12:00:00').toLocaleDateString('en-US', {
                        weekday: 'short',
                        month: 'short',
                        day: 'numeric'
                    }),
                    condition: forecastWeatherInfo.description,
                    highTemp,
                    lowTemp,
                    icon: forecastWeatherInfo.icon
                });
            }
        }

        return formatted;
    }

    /**
     * Get formatted weather data for dashboard
     */
    async getFormattedWeather() {
        const weatherData = await this.getWeatherData();
        return this.formatWeatherForDashboard(weatherData);
    }
}

module.exports = WeatherService;