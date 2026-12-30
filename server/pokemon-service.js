#!/usr/bin/env node

const fs = require('fs');
const path = require('path');
const { exec } = require('child_process');
const util = require('util');

const execPromise = util.promisify(exec);
const PokemonSelector = require('./pokemon-selector');
const config = require('./config');
const { dayOfYear, localDateIso } = require('./local-date');
const { httpGet } = require('./http-get');

const DEFAULT_SPRITE_BASE_URL = 'https://raw.githubusercontent.com/PokeAPI/sprites/master/sprites/pokemon';
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IEND = Buffer.from('IEND');

/**
 * True when the bytes start with the PNG signature and end with an IEND chunk
 * (4 length bytes, 'IEND', 4 CRC bytes). A cut download or an HTML error page
 * fails this.
 */
function isCompletePng(bytes) {
    return Buffer.isBuffer(bytes)
        && bytes.length >= PNG_SIGNATURE.length + 12
        && bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)
        && bytes.subarray(bytes.length - 8, bytes.length - 4).equals(IEND);
}

/**
 * Pokemon Sprite Service Module
 * Fetches daily Pokemon sprites with contextual selection, caching, and e-ink optimization.
 *
 * Now supports all 1025 Pokemon with context-aware selection based on
 * weather, calendar events, and holidays. No Pokemon repeats until all
 * have been shown.
 */

class PokemonService {
    constructor(options = {}) {
        this.cacheDir = options.cacheDir || path.join(__dirname, '..', 'cache', 'pokemon');
        this.mockData = options.mockData || false;
        this.maxPokemonId = options.maxPokemonId || 1025; // All Pokemon
        this.spriteType = options.spriteType || 'pixel'; // 'pixel' for retro sprites, 'artwork' for high-res
        this.optimizerScript = options.optimizerScript || path.join(__dirname, 'optimize-sprite-for-eink.py');
        this.pythonPath = options.pythonPath || config.PYTHON_BIN;
        this.spriteBaseUrl = (options.spriteBaseUrl || DEFAULT_SPRITE_BASE_URL).replace(/\/+$/, '');

        // Initialize contextual selector
        this.selector = new PokemonSelector({
            dataFile: options.dataFile || path.join(__dirname, 'pokemon-data.json'),
            historyFile: options.historyFile || path.join(__dirname, '..', 'cache', 'pokemon-history.json'),
            timezone: options.timezone || config.TIMEZONE
        });

        // The cache folder is created on first write (ensureCacheDir), not here,
        // so constructing a service touches nothing on disk.
    }

    /**
     * Get Pokemon name from the database
     */
    getPokemonName(pokemonId) {
        const pokemon = this.selector.getPokemonById(pokemonId);
        return pokemon ? pokemon.name : `Pokemon #${pokemonId}`;
    }

    /**
     * Select today's Pokemon based on context (weather, calendar, holidays)
     * Falls back to date-based selection if no database available
     *
     * @param {{ weatherData?: any, calendarData?: any, date?: Date }} [options]
     */
    selectDailyPokemon(options = {}) {
        try {
            return this.selector.selectPokemon(options);
        } catch (error) {
            console.warn(`Context selection failed, using fallback: ${error.message}`);
            return this._fallbackSelection();
        }
    }

    /**
     * Fallback: simple date-based selection (used if pokemon-data.json missing)
     */
    _fallbackSelection(date = new Date()) {
        // Same zone as the selector, so both pick from the same calendar day.
        const timeZone = this.selector.timezone;
        const year = Number(localDateIso(date, timeZone).slice(0, 4));
        const seed = year * 1000 + dayOfYear(date, timeZone);
        const pokemonId = (seed % this.maxPokemonId) + 1;

        return {
            id: pokemonId,
            name: this.getPokemonName(pokemonId),
            types: [],
            reason: 'fallback',
            source: 'fallback'
        };
    }

    /** Create the cache folder right before a write; constructors never do. */
    ensureCacheDir() {
        fs.mkdirSync(this.cacheDir, { recursive: true });
    }

    /**
     * Get sprite file paths
     */
    getSpritePaths(pokemonId) {
        return {
            raw: path.join(this.cacheDir, `pokemon_${pokemonId}_raw.png`),
            optimized: path.join(this.cacheDir, `pokemon_${pokemonId}_eink.png`)
        };
    }

    /**
     * Check if optimized sprite is cached
     */
    isSpriteOptimized(pokemonId) {
        const paths = this.getSpritePaths(pokemonId);
        return fs.existsSync(paths.optimized);
    }

    /**
     * Download Pokemon sprite from PokeAPI GitHub.
     *
     * Resolves the raw file path. A raw file already on disk is reused only if
     * it is a complete PNG; the download is checked the same way and written to
     * a .tmp file that is renamed into place, so a cut or wrong reply leaves
     * no raw file behind.
     */
    async downloadSprite(pokemonId) {
        // Choose sprite URL based on type
        // 'pixel': retro 96x96 sprites; otherwise high-res official artwork (475x475)
        const url = this.spriteType === 'pixel'
            ? `${this.spriteBaseUrl}/${pokemonId}.png`
            : `${this.spriteBaseUrl}/other/official-artwork/${pokemonId}.png`;

        const paths = this.getSpritePaths(pokemonId);

        // Check if already downloaded (and not a leftover half file)
        if (fs.existsSync(paths.raw)) {
            let existing = null;
            try {
                existing = fs.readFileSync(paths.raw);
            } catch (error) {
                // unreadable: download it again
            }
            if (isCompletePng(existing)) return paths.raw;
        }

        const bytes = await httpGet(url, { label: 'Pokemon sprite download' });
        if (!isCompletePng(bytes)) {
            throw new Error('Pokemon sprite download did not return a complete PNG');
        }

        // Make the folder right before the write (a failure here rejects).
        this.ensureCacheDir();
        const tmpPath = `${paths.raw}.tmp`;
        try {
            fs.writeFileSync(tmpPath, bytes);
            fs.renameSync(tmpPath, paths.raw);
        } catch (error) {
            fs.rmSync(tmpPath, { force: true });
            throw error;
        }
        return paths.raw;
    }

    /**
     * Optimize sprite for e-ink display
     */
    async optimizeForEink(rawPath, outputPath) {
        // Check if Python environment and optimizer exist
        // (skip the check for bare commands like 'python3' — resolved via PATH)
        if (path.isAbsolute(this.pythonPath) && !fs.existsSync(this.pythonPath)) {
            throw new Error(`Python not found at ${this.pythonPath}`);
        }
        if (!fs.existsSync(this.optimizerScript)) {
            throw new Error(`Optimizer script not found at ${this.optimizerScript}`);
        }

        try {
            const command = `"${this.pythonPath}" "${this.optimizerScript}" "${rawPath}" -o "${outputPath}"`;
            // A stuck Python must not hang the render.
            await execPromise(command, { timeout: 30000 });
            return outputPath;
        } catch (error) {
            throw new Error(`E-ink optimization failed: ${error.message}`, { cause: error });
        }
    }

    /**
     * Get mock Pokemon data for testing
     */
    getMockPokemonData() {
        return {
            id: 25, // Pikachu
            name: 'Pikachu',
            types: ['electric'],
            reason: 'mock',
            spritePath: null,
            source: 'mock'
        };
    }

    /**
     * Get today's Pokemon sprite with contextual selection
     *
     * @param {Object} [context] - Context for selection
     * @param {Object} [context.weatherData] - Formatted weather data
     * @param {Object} [context.calendarData] - Formatted calendar data
     */
    async getTodaysPokemonSprite(context = {}) {
        // Use mock data if enabled
        if (this.mockData) {
            return this.getMockPokemonData();
        }

        // Select Pokemon based on context
        const selected = this.selectDailyPokemon(context);
        const pokemonId = selected.id;
        const pokemonName = selected.name;
        const paths = this.getSpritePaths(pokemonId);

        try {
            // Return cached optimized sprite if available
            if (this.isSpriteOptimized(pokemonId)) {
                return {
                    id: pokemonId,
                    name: pokemonName,
                    types: selected.types || [],
                    reason: selected.reason,
                    spritePath: paths.optimized,
                    source: 'cache'
                };
            }

            // Download raw sprite
            await this.downloadSprite(pokemonId);

            // Optimize for e-ink
            await this.optimizeForEink(paths.raw, paths.optimized);

            return {
                id: pokemonId,
                name: pokemonName,
                types: selected.types || [],
                reason: selected.reason,
                spritePath: paths.optimized,
                source: 'fresh'
            };
        } catch (error) {
            console.warn(`Failed to get Pokemon sprite: ${error.message}`);

            // Return error state without crashing
            return {
                id: pokemonId,
                name: pokemonName,
                types: selected.types || [],
                reason: selected.reason,
                spritePath: null,
                source: 'error',
                error: error.message
            };
        }
    }

    /**
     * Format Pokemon data for dashboard display
     */
    formatPokemonForDashboard(pokemonData) {
        return {
            id: pokemonData.id,
            name: pokemonData.name,
            displayName: `#${pokemonData.id} ${pokemonData.name}`,
            types: pokemonData.types || [],
            reason: pokemonData.reason || '',
            spritePath: pokemonData.spritePath,
            source: pokemonData.source,
            hasSprite: pokemonData.spritePath !== null
        };
    }

    /**
     * Get formatted Pokemon data for dashboard (with context)
     *
     * @param {Object} [context] - Context for selection
     * @param {Object} [context.weatherData] - Formatted weather data
     * @param {Object} [context.calendarData] - Formatted calendar data
     */
    async getFormattedPokemon(context = {}) {
        const pokemonData = await this.getTodaysPokemonSprite(context);
        return this.formatPokemonForDashboard(pokemonData);
    }

    /**
     * Get selection history stats
     */
    getHistoryStats() {
        return this.selector.getHistoryStats();
    }

    /**
     * Clean old cached sprites (keep last N days)
     */
    async cleanOldSprites(daysToKeep = 30) {
        if (!fs.existsSync(this.cacheDir)) return 0; // nothing cached yet
        const files = fs.readdirSync(this.cacheDir);
        const cutoffTime = Date.now() - (daysToKeep * 24 * 60 * 60 * 1000);
        let cleaned = 0;

        for (const file of files) {
            const filePath = path.join(this.cacheDir, file);
            const stats = fs.statSync(filePath);

            if (stats.mtime.getTime() < cutoffTime) {
                fs.unlinkSync(filePath);
                cleaned++;
            }
        }

        return cleaned;
    }
}

module.exports = PokemonService;
