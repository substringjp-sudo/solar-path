/**
 * Single Source of Truth for physical unit constants and empirical optical ratios
 * used across TS, GLSL (WebGL2), and WGSL (WebGPU) atmosphere/cloud/surface pipelines.
 *
 * - PHYSICAL_CONSTS: Unit conversions and physical reference scales (do not casually tune).
 * - OPTICS_RATIOS: Empirical multipliers, floors, and shading weights consolidated in one place.
 */

export const PHYSICAL_CONSTS = {
  /** Luminance (cd/m^2) to linear render radiance scale. */
  CD_TO_RENDER: 4.3e-6,
  /** Target luminance in render units for auto-exposure / luminance buffer normalization. */
  BUF_TARGET_LUM: 5e-4,
  /** Baseline dark night sky luminance (cd/m^2) used as starfield/city-glow reference. */
  STAR_SKY_CD: 0.00032,
  /** Atmospheric aerosol/haze exponential scale height (km). */
  HAZE_SCALE_HEIGHT_KM: 1.5,
  /** Sea-level Rayleigh extinction coefficient at 550 nm (1/km). */
  RAYLEIGH_EXT_550_PER_KM: 0.012,
} as const;

export const OPTICS_RATIOS = {
  cloud: {
    /** Effective vertical fill fraction for converting volumetric cloud density*thickness to column tau. */
    columnFill: 0.04,
    /** Direct-beam attenuation parameters for cloudGroundTrans / cloudBeam. */
    beam: {
      /** Effective slant-path multiplier for water clouds (legacy zenith-neutral factor). */
      water: 1.35,
      /** Forward-scattering reduced extinction multiplier for ice/cirrus clouds. */
      ice: 0.24,
      /** Minimum direct-beam transmittance through optically thin ice/cirrus decks. */
      iceMin: 0.72,
      /** Upper clamp on effective optical depth in exp(-tau) to avoid numerical underflow. */
      tauMax: 6,
      /** Minimum sin(sunAlt) used for 1 / sin(sunAlt) slant airmass (~10.4 deg elevation). */
      slantSinMin: 0.18,
    },
    /** Upper-deck shading weights applied to lower cloud layers. */
    upperShade: {
      water: 0.42,
      ice: 0.16,
    },
    /** Diffuse 3D cloud self-shadow / multiple-scattering blend factor. */
    diffuse3D: 0.4,
    /** Optical depth per (density * km) for low-altitude mist/fog layers. */
    mistTauPerDensityKm: 670,
    /** Cirrus / cirrostratus DNI attenuation parameters. */
    cirrusDni: {
      thinDropMax: 0.55,
      tauOffset: 0.30,
      tauSlope: 0.62,
      tauBase: 0.08,
      csTauPerDensityKm: 57,
    },
  },
  surface: {
    /** Sky ambient desaturation factor on ground/buildings under cloud cover. */
    groundSkyDesat: 0.75,
    /** Weight of air/cloud shade on ground sky irradiance. */
    groundSkyAirShadeWeight: 0.65,
    /** Minimum sky ambient factor on ground. */
    groundSkyMin: 0.74,
    /** Minimum ground fill light multiplier. */
    groundFillMin: 0.45,
    /** Cloud-reflected fill factor on terrain/buildings. */
    cloudFill: 0.5,
    /** Minimum ambient occlusion/sky factor on vertical building walls. */
    wallAmbMin: 0.68,
    /** Blend factor between wall sky ambient and zenith sky ambient. */
    wallAmbBlend: 0.70,
    /** Unified global cloud transmittance floor for buildings and terrain under heavy overcast. */
    minGlobalCloudTrans: 0.04,
    /** Clear-sky wall azimuth shading base multiplier (damped toward 1.0 under overcast). */
    wallAzBase: 0.90,
    /** Clear-sky wall azimuth sun-facing amplitude. */
    wallAzSunAmp: 0.14,
    /** Clear-sky wall azimuth perpendicular-to-sun amplitude. */
    wallAzPerpAmp: 0.08,
    /** Warm ground bounce irradiance weights on vertical walls (sky / sun). */
    wallWarmBounce: {
      sky: 0.25,
      sun: 0.15,
    },
    /** Building-to-building inter-reflection irradiance weights (sky / sun). */
    wallInterRefl: {
      sky: 0.10,
      sun: 0.035,
    },
  },
  haze: {
    /** Background aerosol optical depth (AOD) floor on clean days. */
    backgroundAod: 0.06,
    /** Haze layer alpha multiplier. */
    alphaScale: 0.45,
    /** Maximum haze layer opacity clamp. */
    alphaMax: 0.75,
    /** Delta-Eddington asymmetry/forward-scatter reduction factor k. */
    deltaEddingtonK: 0.52,
    /** Multiple-scattering boost at low optical depth. */
    msBoostLo: 0.30,
    /** Multiple-scattering boost at high optical depth. */
    msBoostHi: 0.38,
    /** Multiple-scattering boost under cloud shadow. */
    msBoostShade: 0.175,
    /** Soft transition fraction at haze layer boundaries. */
    layerSoftFrac: 0.12,
  },
  exposure: {
    /** Overcast auto-exposure compensation exponent. */
    overcastExp: -0.78,
    /** Maximum overcast exposure boost multiplier. */
    overcastMax: 7,
    /** Minimum spot-meter transmittance floor. */
    spotMin: 0.3,
  },
  city: {
    /** Base city light-pollution skyglow multiplier. */
    baseMul: 8,
    /** Upward city light scatter onto cloud bases. */
    cloudUpMul: 0.45,
    /** Starfield-relative city glow multiplier on clouds. */
    starCloudMul: 6.5,
    /** Artificial ambient light fraction on clouds. */
    artCloudAmbMul: 0.26,
    /** City glow multiplier in lower atmosphere/air. */
    airMul: 1.35,
    /** City night irradiance multiplier on terrain. */
    terrainIrrMul: 16.0,
    /** Starfield-relative city glow multiplier on terrain. */
    starTerrainMul: 6.5,
    /** Building uplight irradiance multiplier. */
    uplightIrrMul: 34.0,
  },
  weather: {
    /** Precipitation rate (mm/h) threshold for close-range rain effects. */
    rainCloseMm: 0.25,
    /** Reference CAPE (J/kg) for convective cloud scaling. */
    convectionCapeRef: 1800,
    /** Critical mid-level relative humidity threshold for mid-cloud formation. */
    midRhCrit: 0.8,
  },
} as const;
