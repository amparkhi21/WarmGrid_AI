// Generated from AI Engine c0b1c1f OpenAPI; do not hand edit.
// SHA256: 2f605b927127a3aea32514ab805abe317dd87e8f1d79cdb77aca6cf3bc64a9e4
import { z } from 'zod';

export const HealthDataSchema = z.object({"service": z.literal("warmgrid-ai-engine").optional(),
"status": z.literal("healthy").optional(),
"version": z.string()}).strict();
export type HealthData = z.infer<typeof HealthDataSchema>;

export const Success_HealthData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": HealthDataSchema}).strict();
export type Success_HealthData_ = z.infer<typeof Success_HealthData_Schema>;

export const AICapabilitiesSchema = z.object({"implementedFeatures": z.array(z.string()),
"languages": z.array(z.union([z.literal("en"), z.literal("hi"), z.literal("hinglish")])),
"bedrockImplemented": z.literal(true).optional(),
"bedrockConfigured": z.boolean(),
"bedrockEnabled": z.boolean(),
"fallbackAvailable": z.boolean(),
"defaultLanguage": z.union([z.literal("en"), z.literal("hi"), z.literal("hinglish")]),
"liveAwsVerified": z.literal(false).optional(),
"verification": z.literal("MOCKED_ONLY").optional(),
"generationStyle": z.literal("EVIDENCE_SELECTION_WITH_CONTROLLED_MULTILINGUAL_TEMPLATES").optional(),
"maxContextBytes": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"maxRequestBytes": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"maxHistoryMessages": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"requiresBackendAuthentication": z.literal(true).optional(),
"grantsExecutionPermission": z.literal(false).optional()}).strict();
export type AICapabilities = z.infer<typeof AICapabilitiesSchema>;

export const Success_AICapabilities_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": AICapabilitiesSchema}).strict();
export type Success_AICapabilities_ = z.infer<typeof Success_AICapabilities_Schema>;

export const WeatherSourceSchema = z.object({"name": z.literal("Open-Meteo").optional(),
"attributionUrl": z.literal("https://open-meteo.com/").optional(),
"documentationUrl": z.literal("https://open-meteo.com/en/docs").optional(),
"providerLatitude": z.number().min(-90).max(90),
"providerLongitude": z.number().min(-180).max(180),
"timezone": z.literal("UTC").optional(),
"currentIntervalSeconds": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER)}).strict();
export type WeatherSource = z.infer<typeof WeatherSourceSchema>;

export const WeatherUnitsSchema = z.object({"temperature": z.literal("°C").optional(),
"windSpeed": z.literal("km/h").optional(),
"precipitation": z.literal("mm").optional(),
"snowfall": z.literal("cm").optional(),
"humidity": z.literal("%").optional(),
"precipitationProbability": z.literal("%").optional(),
"timestamps": z.literal("UTC").optional()}).strict();
export type WeatherUnits = z.infer<typeof WeatherUnitsSchema>;

export const WeatherErrorCodeSchema = z.union([z.literal("WEATHER_DISABLED"), z.literal("WEATHER_PROVIDER_UNAVAILABLE"), z.literal("WEATHER_TIMEOUT"), z.literal("WEATHER_RATE_LIMITED"), z.literal("INVALID_WEATHER_RESPONSE"), z.literal("INSUFFICIENT_FORECAST_DATA")]);
export type WeatherErrorCode = z.infer<typeof WeatherErrorCodeSchema>;

export const ForecastHoursSchema = z.union([z.literal(24), z.literal(48)]);
export type ForecastHours = z.infer<typeof ForecastHoursSchema>;

export const MetricCoverageSchema = z.object({"expectedCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"availableCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"missingCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"complete": z.boolean()}).strict();
export type MetricCoverage = z.infer<typeof MetricCoverageSchema>;

export const ForecastCoverageSchema = z.object({"expectedHours": ForecastHoursSchema,
"presentHours": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"missingTimestamps": z.array(z.iso.datetime({ offset: true })),
"metrics": z.record(z.string(), MetricCoverageSchema),
"complete": z.boolean()}).strict();
export type ForecastCoverage = z.infer<typeof ForecastCoverageSchema>;

export const WeatherDataSchema = z.object({"latitude": z.number().min(-90).max(90),
"longitude": z.number().min(-180).max(180),
"currentTemperature": z.union([z.number(), z.null()]),
"apparentTemperature": z.union([z.number(), z.null()]),
"humidity": z.union([z.number(), z.null()]),
"currentWindSpeed": z.union([z.number(), z.null()]),
"currentPrecipitation": z.union([z.number(), z.null()]),
"weatherCode": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.null()]),
"observedAt": z.iso.datetime({ offset: true }),
"analyzedAt": z.iso.datetime({ offset: true }),
"fetchedAt": z.iso.datetime({ offset: true }),
"expiresAt": z.iso.datetime({ offset: true }),
"cacheAgeSeconds": z.number(),
"observationAgeSeconds": z.number(),
"currentMissingValues": z.array(z.string()),
"source": z.union([z.literal("OPEN_METEO"), z.literal("SYNTHETIC_FIXTURE")]).optional(),
"sourceMetadata": WeatherSourceSchema,
"units": WeatherUnitsSchema.optional(),
"isSynthetic": z.boolean().optional(),
"isCached": z.boolean().optional(),
"isStale": z.boolean().optional(),
"fallbackReason": z.union([WeatherErrorCodeSchema, z.null()]).optional(),
"forecastHours": z.union([ForecastHoursSchema, z.null()]).optional(),
"windowStart": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"windowEnd": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"minimumTemperature": z.union([z.number(), z.null()]).optional(),
"maximumTemperature": z.union([z.number(), z.null()]).optional(),
"averageTemperature": z.union([z.number(), z.null()]).optional(),
"minimumApparentTemperature": z.union([z.number(), z.null()]).optional(),
"maximumWindSpeed": z.union([z.number(), z.null()]).optional(),
"averageHumidity": z.union([z.number(), z.null()]).optional(),
"totalPrecipitation": z.union([z.number(), z.null()]).optional(),
"maximumPrecipitationProbability": z.union([z.number(), z.null()]).optional(),
"totalSnowfall": z.union([z.number(), z.null()]).optional(),
"coldestTimestamp": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"temperatureDrop": z.union([z.number(), z.null()]).optional(),
"coverage": z.union([ForecastCoverageSchema, z.null()]).optional()}).strict();
export type WeatherData = z.infer<typeof WeatherDataSchema>;

export const Success_WeatherData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": WeatherDataSchema}).strict();
export type Success_WeatherData_ = z.infer<typeof Success_WeatherData_Schema>;

export const WeatherLocationSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"latitude": z.number().min(-90).max(90),
"longitude": z.number().min(-180).max(180)}).strict();
export type WeatherLocation = z.infer<typeof WeatherLocationSchema>;

export const WeatherBatchInputSchema = z.object({"locations": z.array(WeatherLocationSchema).min(1).max(25),
"hours": ForecastHoursSchema.optional()}).strict();
export type WeatherBatchInput = z.infer<typeof WeatherBatchInputSchema>;

export const WeatherItemErrorSchema = z.object({"code": WeatherErrorCodeSchema,
"message": z.string()}).strict();
export type WeatherItemError = z.infer<typeof WeatherItemErrorSchema>;

export const WeatherBatchItemSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"success": z.boolean(),
"data": z.union([WeatherDataSchema, z.null()]).optional(),
"error": z.union([WeatherItemErrorSchema, z.null()]).optional()}).strict();
export type WeatherBatchItem = z.infer<typeof WeatherBatchItemSchema>;

export const WeatherBatchDataSchema = z.object({"results": z.array(WeatherBatchItemSchema),
"successfulCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"failedCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"partial": z.boolean()}).strict();
export type WeatherBatchData = z.infer<typeof WeatherBatchDataSchema>;

export const Success_WeatherBatchData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": WeatherBatchDataSchema}).strict();
export type Success_WeatherBatchData_ = z.infer<typeof Success_WeatherBatchData_Schema>;

export const ResourceTypeSchema = z.union([z.literal("BLANKET"), z.literal("JACKET"), z.literal("SWEATER"), z.literal("GLOVES"), z.literal("SOCKS"), z.literal("OTHER")]);
export type ResourceType = z.infer<typeof ResourceTypeSchema>;

export const ConfirmedIncomingResourceSchema = z.object({"allocationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"status": z.union([z.literal("APPROVED"), z.literal("RESERVED"), z.literal("IN_TRANSIT")]),
"deliveryId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]).optional(),
"destinationRevision": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional()}).strict();
export type ConfirmedIncomingResource = z.infer<typeof ConfirmedIncomingResourceSchema>;

export const RiskLevelSchema = z.union([z.literal("Critical"), z.literal("High"), z.literal("Moderate"), z.literal("Low")]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const ResourceRequirementSchema = z.object({"resourceType": ResourceTypeSchema,
"requiredQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"availableQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"confirmedIncomingQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"netUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional()}).strict();
export type ResourceRequirement = z.infer<typeof ResourceRequirementSchema>;

export const ShelterSchema = z.object({"id": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"version": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"createdAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"updatedAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"isDemo": z.union([z.boolean(), z.null()]).optional(),
"name": z.string().min(1).max(200),
"area": z.string().min(1).max(200),
"lat": z.number().min(-90).max(90),
"lng": z.number().min(-180).max(180),
"people": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"needed": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"received": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"temp": z.number().min(-100).max(70),
"risk": RiskLevelSchema,
"status": z.union([z.literal("ACTIVE"), z.literal("INACTIVE")]).optional(),
"address": z.union([z.string().max(500), z.null()]).optional(),
"city": z.union([z.string().max(100), z.null()]).optional(),
"state": z.union([z.string().max(100), z.null()]).optional(),
"maxCapacity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"currentOccupancy": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"vulnerablePopulation": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"overCapacity": z.union([z.boolean(), z.null()]).optional(),
"assignedManagerId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]).optional(),
"requirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"requirements": z.array(ResourceRequirementSchema).max(6).optional()}).strict();
export type Shelter = z.infer<typeof ShelterSchema>;

export const SingleRiskRequestSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"confirmedIncoming": z.union([z.array(ConfirmedIncomingResourceSchema).max(10000), z.null()]).optional(),
"hours": ForecastHoursSchema.optional(),
"shelter": ShelterSchema}).strict();
export type SingleRiskRequest = z.infer<typeof SingleRiskRequestSchema>;

export const ComponentResultSchema = z.object({"score": z.union([z.number(), z.null()]),
"weight": z.number(),
"weightedContribution": z.union([z.number(), z.null()]),
"explanation": z.string()}).strict();
export type ComponentResult = z.infer<typeof ComponentResultSchema>;

export const RiskComponentsSchema = z.object({"temperature": ComponentResultSchema,
"shortage": ComponentResultSchema,
"vulnerability": ComponentResultSchema,
"occupancy": ComponentResultSchema}).strict();
export type RiskComponents = z.infer<typeof RiskComponentsSchema>;

export const ResourceShortageSchema = z.object({"resourceType": ResourceTypeSchema,
"requirementSource": z.union([z.literal("EXPLICIT"), z.literal("LEGACY_BLANKET_ALIASES"), z.literal("MISSING")]),
"requiredQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"availableQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"confirmedIncomingQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"incomingSource": z.union([z.literal("ALLOCATION_PROVENANCE"), z.literal("BACKEND_SUMMARY"), z.literal("NOT_REQUIRED"), z.literal("MISSING")]).optional(),
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"netUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"shortageRatio": z.union([z.number(), z.null()]).optional(),
"shortageScore": z.union([z.number(), z.null()]).optional(),
"configuredWeight": z.number(),
"normalizedWeight": z.number().optional(),
"includedInWeightedMean": z.boolean().optional(),
"issues": z.array(z.string()).optional()}).strict();
export type ResourceShortage = z.infer<typeof ResourceShortageSchema>;

export const OccupancyContextSchema = z.object({"currentOccupancy": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"capacity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"occupancyPercentage": z.union([z.number(), z.null()]),
"isOverCapacity": z.union([z.boolean(), z.null()]),
"excessPopulation": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()])}).strict();
export type OccupancyContext = z.infer<typeof OccupancyContextSchema>;

export const DataQualityStateSchema = z.union([z.literal("COMPLETE"), z.literal("PARTIAL"), z.literal("STALE"), z.literal("INSUFFICIENT_DATA")]);
export type DataQualityState = z.infer<typeof DataQualityStateSchema>;

export const QualityIssueSchema = z.object({"code": z.string(),
"message": z.string()}).strict();
export type QualityIssue = z.infer<typeof QualityIssueSchema>;

export const DataQualitySchema = z.object({"state": DataQualityStateSchema,
"issues": z.array(QualityIssueSchema)}).strict();
export type DataQuality = z.infer<typeof DataQualitySchema>;

export const ComponentNameSchema = z.union([z.literal("temperature"), z.literal("shortage"), z.literal("vulnerability"), z.literal("occupancy")]);
export type ComponentName = z.infer<typeof ComponentNameSchema>;

export const RiskFactorSchema = z.object({"component": ComponentNameSchema,
"weightedContribution": z.number(),
"explanation": z.string()}).strict();
export type RiskFactor = z.infer<typeof RiskFactorSchema>;

export const RiskAssessmentSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterName": z.string(),
"shelterStatus": z.union([z.literal("ACTIVE"), z.literal("INACTIVE")]),
"shelterVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"requirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"riskScore": z.union([z.number(), z.null()]),
"classification": z.union([z.union([z.literal("LOW"), z.literal("MODERATE"), z.literal("HIGH"), z.literal("CRITICAL")]), z.null()]),
"riskLevel": z.union([RiskLevelSchema, z.null()]),
"components": RiskComponentsSchema,
"resourceShortages": z.array(ResourceShortageSchema),
"occupancy": OccupancyContextSchema,
"weather": z.union([WeatherDataSchema, z.null()]),
"temperatureUsed": z.union([z.number(), z.null()]),
"temperatureMeasurementType": z.union([z.union([z.literal("MINIMUM_FORECAST_APPARENT"), z.literal("MINIMUM_FORECAST_AIR")]), z.null()]),
"forecastHours": ForecastHoursSchema,
"dataQuality": DataQualitySchema,
"primaryRiskFactors": z.array(RiskFactorSchema),
"recommendedAction": z.string(),
"explanation": z.string(),
"manualReviewRequired": z.boolean(),
"provisional": z.boolean(),
"isEmpty": z.boolean(),
"eligibleForRanking": z.boolean(),
"advisoryOnly": z.literal(true).optional(),
"algorithmVersion": z.string(),
"calculatedAt": z.iso.datetime({ offset: true })}).strict();
export type RiskAssessment = z.infer<typeof RiskAssessmentSchema>;

export const Success_RiskAssessment_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": RiskAssessmentSchema}).strict();
export type Success_RiskAssessment_ = z.infer<typeof Success_RiskAssessment_Schema>;

export const BatchRiskRequestSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"confirmedIncoming": z.union([z.array(ConfirmedIncomingResourceSchema).max(10000), z.null()]).optional(),
"hours": ForecastHoursSchema.optional(),
"shelters": z.array(ShelterSchema).min(1).max(25)}).strict();
export type BatchRiskRequest = z.infer<typeof BatchRiskRequestSchema>;

export const RiskBatchDataSchema = z.object({"results": z.array(RiskAssessmentSchema),
"scoredCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"unscoredCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"manualReviewCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"partial": z.boolean()}).strict();
export type RiskBatchData = z.infer<typeof RiskBatchDataSchema>;

export const Success_RiskBatchData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": RiskBatchDataSchema}).strict();
export type Success_RiskBatchData_ = z.infer<typeof Success_RiskBatchData_Schema>;

export const RankedAssessmentSchema = z.object({"position": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"assessment": RiskAssessmentSchema,
"rankingExplanation": z.string()}).strict();
export type RankedAssessment = z.infer<typeof RankedAssessmentSchema>;

export const ExcludedAssessmentSchema = z.object({"assessment": RiskAssessmentSchema,
"reason": z.union([z.literal("INACTIVE_SHELTER"), z.literal("EMPTY_SHELTER")])}).strict();
export type ExcludedAssessment = z.infer<typeof ExcludedAssessmentSchema>;

export const RiskRankingDataSchema = z.object({"ranked": z.array(RankedAssessmentSchema),
"manualReview": z.array(RiskAssessmentSchema),
"excluded": z.array(ExcludedAssessmentSchema),
"algorithmVersion": z.string()}).strict();
export type RiskRankingData = z.infer<typeof RiskRankingDataSchema>;

export const Success_RiskRankingData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": RiskRankingDataSchema}).strict();
export type Success_RiskRankingData_ = z.infer<typeof Success_RiskRankingData_Schema>;

export const DemandIncomingSchema = z.object({"allocationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"status": z.union([z.literal("APPROVED"), z.literal("RESERVED"), z.literal("IN_TRANSIT")]),
"deliveryId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]).optional(),
"destinationRevision": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"expectedArrivalAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"alreadyIncludedInAvailable": z.boolean().optional(),
"deliveryStatus": z.union([z.union([z.literal("Pending"), z.literal("In transit"), z.literal("Delivered"), z.literal("PENDING"), z.literal("CLAIMED"), z.literal("PICKED_UP"), z.literal("IN_TRANSIT"), z.literal("DELIVERED"), z.literal("CANCELLED"), z.literal("FAILED"), z.literal("RETURNED")]), z.null()]).optional()}).strict();
export type DemandIncoming = z.infer<typeof DemandIncomingSchema>;

export const DemandHoursSchema = z.union([z.literal(0), z.literal(24), z.literal(48)]);
export type DemandHours = z.infer<typeof DemandHoursSchema>;

export const OccupancyProjectionSchema = z.object({"currentOccupancy": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"expectedArrivals": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"expectedDepartures": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"projectedOccupancy": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"forecastHours": z.union([z.literal(24), z.literal(48)]),
"generatedAt": z.iso.datetime({ offset: true }),
"source": z.string().min(1).max(200)}).strict();
export type OccupancyProjection = z.infer<typeof OccupancyProjectionSchema>;

export const AuthorizedFutureRequirementSchema = z.object({"resourceType": ResourceTypeSchema,
"requiredQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"effectiveAt": z.iso.datetime({ offset: true }),
"authorizationReference": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"source": z.string().min(1).max(200)}).strict();
export type AuthorizedFutureRequirement = z.infer<typeof AuthorizedFutureRequirementSchema>;

export const SingleDemandRequestSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"confirmedIncoming": z.union([z.array(DemandIncomingSchema).max(10000), z.null()]).optional(),
"forecastHours": DemandHoursSchema.optional(),
"asOf": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"shelter": ShelterSchema,
"projection": z.union([OccupancyProjectionSchema, z.null()]).optional(),
"futureRequirements": z.array(AuthorizedFutureRequirementSchema).max(6).optional()}).strict();
export type SingleDemandRequest = z.infer<typeof SingleDemandRequestSchema>;

export const IncomingTimingSchema = z.object({"eligibleQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"unknownArrivalQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"lateArrivalQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"overdueQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"excludedQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"conservative": z.boolean()}).strict();
export type IncomingTiming = z.infer<typeof IncomingTimingSchema>;

export const DemandClassificationSchema = z.union([z.literal("NO_SHORTAGE"), z.literal("CURRENT_SHORTAGE"), z.literal("PROJECTED_SHORTAGE"), z.literal("CURRENT_AND_PROJECTED_SHORTAGE"), z.literal("INSUFFICIENT_DATA")]);
export type DemandClassification = z.infer<typeof DemandClassificationSchema>;

export const ShortageSeveritySchema = z.union([z.literal("NONE"), z.literal("LOW"), z.literal("MODERATE"), z.literal("HIGH"), z.literal("CRITICAL"), z.literal("UNKNOWN")]);
export type ShortageSeverity = z.infer<typeof ShortageSeveritySchema>;

export const ResourceDemandSchema = z.object({"resourceType": ResourceTypeSchema,
"currentRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"availableQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"confirmedIncoming": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"currentNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"surplusQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"projectedRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"projectedAvailable": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"projectedPhysicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"eligibleIncomingQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"projectedNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"additionalProjectedDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"policySuggestedRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"requirementProjectionSource": z.union([z.literal("CURRENT_SNAPSHOT"), z.literal("AUTHORIZED_UPDATE"), z.literal("PER_PERSON_POLICY"), z.literal("VERIFIED_REQUIREMENTS_BASELINE"), z.literal("MISSING")]),
"authorizationReference": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]).optional(),
"authorizationSource": z.union([z.string().min(1).max(200), z.null()]).optional(),
"requirementEffectiveAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"incomingTiming": IncomingTimingSchema,
"classification": DemandClassificationSchema,
"currentSeverity": ShortageSeveritySchema,
"projectedSeverity": ShortageSeveritySchema,
"perPersonPolicy": z.union([z.number(), z.null()]),
"weatherBufferStatus": z.union([z.literal("DISABLED"), z.literal("APPLIED"), z.literal("NOT_TRIGGERED"), z.literal("UNAVAILABLE")]).optional(),
"weatherBufferQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"weatherBufferProvisional": z.boolean().optional(),
"weatherAdjustedRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"weatherAdjustedNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"weatherTriggers": z.array(z.string()).optional(),
"issues": z.array(z.string()).optional(),
"explanation": z.string().optional()}).strict();
export type ResourceDemand = z.infer<typeof ResourceDemandSchema>;

export const DemandQualityStateSchema = z.union([z.literal("VERIFIED"), z.literal("BASELINE_SCENARIO"), z.literal("PROJECTED"), z.literal("PARTIAL"), z.literal("INSUFFICIENT_DATA")]);
export type DemandQualityState = z.infer<typeof DemandQualityStateSchema>;

export const DemandQualitySchema = z.object({"state": DemandQualityStateSchema,
"issues": z.array(QualityIssueSchema),
"assumptions": z.array(z.string())}).strict();
export type DemandQuality = z.infer<typeof DemandQualitySchema>;

export const DemandEstimateSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterStatus": z.union([z.literal("ACTIVE"), z.literal("INACTIVE")]),
"currentOccupancy": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"projectedOccupancy": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"isOverCapacity": z.union([z.boolean(), z.null()]),
"projectionSource": z.union([z.literal("CURRENT_SNAPSHOT"), z.literal("BASELINE_SCENARIO"), z.literal("EXPLICIT_INPUT")]),
"projection": z.union([OccupancyProjectionSchema, z.null()]),
"forecastHours": DemandHoursSchema,
"asOf": z.iso.datetime({ offset: true }),
"horizonEnd": z.iso.datetime({ offset: true }),
"calculatedAt": z.iso.datetime({ offset: true }),
"dataSource": z.literal("BACKEND_SNAPSHOT").optional(),
"resources": z.array(ResourceDemandSchema),
"classification": DemandClassificationSchema,
"riskContext": RiskAssessmentSchema,
"importantShortageFactors": z.array(z.string()),
"dataQuality": DemandQualitySchema,
"manualReviewRequired": z.boolean(),
"advisoryOnly": z.literal(true).optional(),
"algorithmVersion": z.string()}).strict();
export type DemandEstimate = z.infer<typeof DemandEstimateSchema>;

export const Success_DemandEstimate_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": DemandEstimateSchema}).strict();
export type Success_DemandEstimate_ = z.infer<typeof Success_DemandEstimate_Schema>;

export const ShelterDemandPlanSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"projection": z.union([OccupancyProjectionSchema, z.null()]).optional(),
"futureRequirements": z.array(AuthorizedFutureRequirementSchema).max(6).optional()}).strict();
export type ShelterDemandPlan = z.infer<typeof ShelterDemandPlanSchema>;

export const BatchDemandRequestSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"confirmedIncoming": z.union([z.array(DemandIncomingSchema).max(10000), z.null()]).optional(),
"forecastHours": DemandHoursSchema.optional(),
"asOf": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"shelters": z.array(ShelterSchema).min(1).max(25),
"plans": z.array(ShelterDemandPlanSchema).max(25).optional()}).strict();
export type BatchDemandRequest = z.infer<typeof BatchDemandRequestSchema>;

export const DemandBatchDataSchema = z.object({"results": z.array(DemandEstimateSchema),
"estimatedCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"incompleteCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"partial": z.boolean()}).strict();
export type DemandBatchData = z.infer<typeof DemandBatchDataSchema>;

export const Success_DemandBatchData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": DemandBatchDataSchema}).strict();
export type Success_DemandBatchData_ = z.infer<typeof Success_DemandBatchData_Schema>;

export const ResourceDemandTotalSchema = z.object({"resourceType": ResourceTypeSchema,
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"currentNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"surplusQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"projectedNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"additionalProjectedDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"knownCurrentNetDemandSubtotal": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"knownProjectedNetDemandSubtotal": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"missingCurrentShelters": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"missingProjectedShelters": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"issues": z.array(z.string())}).strict();
export type ResourceDemandTotal = z.infer<typeof ResourceDemandTotalSchema>;

export const DemandSummaryDataSchema = z.object({"results": z.array(DemandEstimateSchema),
"totals": z.array(ResourceDemandTotalSchema),
"forecastHours": DemandHoursSchema,
"manualReviewRequired": z.boolean()}).strict();
export type DemandSummaryData = z.infer<typeof DemandSummaryDataSchema>;

export const Success_DemandSummaryData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": DemandSummaryDataSchema}).strict();
export type Success_DemandSummaryData_ = z.infer<typeof Success_DemandSummaryData_Schema>;

export const InventoryTotalsSchema = z.object({"availableQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"reservedQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"inTransitQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"distributedQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"receivedQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991)}).strict();
export type InventoryTotals = z.infer<typeof InventoryTotalsSchema>;

export const CollectionCentreSchema = z.object({"id": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"version": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"createdAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"updatedAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"isDemo": z.union([z.boolean(), z.null()]).optional(),
"name": z.string().min(1).max(200),
"area": z.string().min(1).max(200),
"lat": z.number().min(-90).max(90),
"lng": z.number().min(-180).max(180),
"status": z.union([z.literal("ACTIVE"), z.literal("INACTIVE")]).optional(),
"address": z.union([z.string().max(500), z.null()]).optional(),
"city": z.union([z.string().max(100), z.null()]).optional(),
"state": z.union([z.string().max(100), z.null()]).optional(),
"inventorySummary": z.union([InventoryTotalsSchema, z.null()]).optional()}).strict();
export type CollectionCentre = z.infer<typeof CollectionCentreSchema>;

export const ResourceInventorySchema = z.object({"availableQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"reservedQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"inTransitQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"distributedQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"receivedQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"id": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"version": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"createdAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"updatedAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"isDemo": z.union([z.boolean(), z.null()]).optional(),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"status": z.union([z.literal("ACTIVE"), z.literal("FROZEN")]).optional(),
"totalReceivedQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"lastUpdatedAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"lowStockThreshold": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"lowStock": z.union([z.boolean(), z.null()]).optional(),
"availability": z.union([z.union([z.literal("AVAILABLE"), z.literal("OUT_OF_STOCK")]), z.null()]).optional()}).strict();
export type ResourceInventory = z.infer<typeof ResourceInventorySchema>;

export const BatchAllocationRequestSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"snapshotGeneratedAt": z.iso.datetime({ offset: true }),
"shelters": z.array(ShelterSchema).min(1).max(25),
"collectionCentres": z.array(CollectionCentreSchema).min(1).max(50),
"inventory": z.array(ResourceInventorySchema).max(300).optional(),
"confirmedIncoming": z.union([z.array(DemandIncomingSchema).max(10000), z.null()]).optional(),
"riskSnapshots": z.array(RiskAssessmentSchema).max(25).optional(),
"demandMode": z.union([z.literal("CURRENT"), z.literal("PROJECTED")]).optional(),
"forecastHours": z.union([z.literal(24), z.literal(48)]).optional(),
"plans": z.array(ShelterDemandPlanSchema).max(25).optional(),
"resourceTypes": z.array(ResourceTypeSchema).min(1).max(6).optional()}).strict();
export type BatchAllocationRequest = z.infer<typeof BatchAllocationRequestSchema>;

export const PriorityBreakdownSchema = z.object({"riskScore": z.number(),
"remainingDemandScore": z.number(),
"proximityScore": z.number(),
"riskWeight": z.number(),
"demandWeight": z.number(),
"proximityWeight": z.number(),
"riskContribution": z.number(),
"demandContribution": z.number(),
"proximityContribution": z.number(),
"priorityScore": z.number()}).strict();
export type PriorityBreakdown = z.infer<typeof PriorityBreakdownSchema>;

export const AllocationStepSchema = z.object({"sequence": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"phase": z.union([z.literal("FAIR_SHARE"), z.literal("GREEDY_PRIORITY")]),
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"priority": PriorityBreakdownSchema,
"remainingSourceInventory": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingShelterDemand": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991)}).strict();
export type AllocationStep = z.infer<typeof AllocationStepSchema>;

export const AllocationRecommendationSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"inventoryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"riskScore": z.number(),
"riskClassification": z.string(),
"verifiedNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"initialPlanDemand": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"availableSourceStock": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"distanceKm": z.number(),
"distanceMethod": z.literal("HAVERSINE_GREAT_CIRCLE").optional(),
"priorityScore": z.number(),
"priority": PriorityBreakdownSchema,
"fairShareContribution": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"priorityAllocationContribution": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingSourceInventory": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingShelterDemand": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"inventoryVersion": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"requirementVersion": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"recommendationSource": z.literal("AI").optional(),
"planningOnly": z.boolean(),
"requiresBackendRevalidation": z.literal(true).optional(),
"requiresNgoApproval": z.literal(true).optional(),
"backendProposalPartCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"steps": z.array(AllocationStepSchema),
"explanation": z.string(),
"algorithmVersion": z.string()}).strict();
export type AllocationRecommendation = z.infer<typeof AllocationRecommendationSchema>;

export const ResourceAllocationSummarySchema = z.object({"resourceType": ResourceTypeSchema,
"demandBasis": z.union([z.literal("CURRENT_VERIFIED"), z.literal("PROJECTED_PLANNING")]),
"totalPlanDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"totalAvailableSupply": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"knownSupplySubtotal": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"eligibleSupply": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"missingInventoryBuckets": z.array(z.string()),
"totalVerifiedNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"knownNetDemandSubtotal": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"eligibleNetDemand": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"totalRecommendedAllocation": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingInventory": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"demandCoveragePercentage": z.union([z.number(), z.null()]),
"inventoryUtilizationPercentage": z.number(),
"sheltersWithUnmetDemand": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"criticalSheltersSupported": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"fairnessTargetQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"fairShareAllocated": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"minimumTargetsAchieved": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"minimumTargetsNotAchieved": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"manualReviewShelters": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")))}).strict();
export type ResourceAllocationSummary = z.infer<typeof ResourceAllocationSummarySchema>;

export const DemandBalanceSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"initialNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"recommendedAllocation": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"eligible": z.boolean(),
"exclusionReasons": z.array(z.string()),
"fairnessTarget": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"fairShareAllocated": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"minimumTargetAchieved": z.boolean()}).strict();
export type DemandBalance = z.infer<typeof DemandBalanceSchema>;

export const InventoryBalanceSchema = z.object({"inventoryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"inventoryVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"initialAvailable": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"recommendedAllocation": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingAvailable": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"eligible": z.boolean(),
"exclusionReasons": z.array(z.string())}).strict();
export type InventoryBalance = z.infer<typeof InventoryBalanceSchema>;

export const ManualReviewSchema = z.object({"entityType": z.union([z.literal("SHELTER"), z.literal("INVENTORY"), z.literal("SNAPSHOT")]),
"entityId": z.string(),
"resourceType": z.union([ResourceTypeSchema, z.null()]).optional(),
"reasons": z.array(z.string())}).strict();
export type ManualReview = z.infer<typeof ManualReviewSchema>;

export const AllocationSnapshotMetadataSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"snapshotGeneratedAt": z.iso.datetime({ offset: true }),
"snapshotAgeSeconds": z.number(),
"demandMode": z.union([z.literal("CURRENT"), z.literal("PROJECTED")]),
"containsDemoData": z.boolean(),
"source": z.literal("CALLER_SUPPLIED_SNAPSHOT").optional()}).strict();
export type AllocationSnapshotMetadata = z.infer<typeof AllocationSnapshotMetadataSchema>;

export const AllocationResultSchema = z.object({"recommendations": z.array(AllocationRecommendationSchema),
"resourceSummaries": z.array(ResourceAllocationSummarySchema),
"unfulfilledDemand": z.array(DemandBalanceSchema),
"unusedInventory": z.array(InventoryBalanceSchema),
"manualReview": z.array(ManualReviewSchema),
"warnings": z.array(z.string()),
"algorithmVersion": z.string(),
"generatedAt": z.iso.datetime({ offset: true }),
"snapshotMetadata": AllocationSnapshotMetadataSchema,
"planningOnly": z.boolean(),
"advisoryOnly": z.literal(true).optional(),
"allocationSteps": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"heapPops": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"staleHeapEntriesSkipped": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"demandContext": z.array(DemandEstimateSchema)}).strict();
export type AllocationResult = z.infer<typeof AllocationResultSchema>;

export const Success_AllocationResult_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": AllocationResultSchema}).strict();
export type Success_AllocationResult_ = z.infer<typeof Success_AllocationResult_Schema>;

export const ShelterWeatherSnapshotSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"weather": z.union([WeatherDataSchema, z.null()])}).strict();
export type ShelterWeatherSnapshot = z.infer<typeof ShelterWeatherSnapshotSchema>;

export const SimulationBaselineInputSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"snapshotGeneratedAt": z.iso.datetime({ offset: true }),
"shelters": z.array(ShelterSchema).min(1).max(25),
"collectionCentres": z.array(CollectionCentreSchema).min(1).max(50),
"inventory": z.array(ResourceInventorySchema).max(300).optional(),
"confirmedIncoming": z.union([z.array(DemandIncomingSchema).max(10000), z.null()]).optional(),
"riskSnapshots": z.array(RiskAssessmentSchema).max(25).optional(),
"demandMode": z.literal("PROJECTED").optional(),
"forecastHours": z.union([z.literal(24), z.literal(48)]).optional(),
"plans": z.array(ShelterDemandPlanSchema).max(25).optional(),
"resourceTypes": z.array(ResourceTypeSchema).min(1).max(6).optional(),
"weatherMode": z.union([z.literal("SNAPSHOT_ONLY"), z.literal("FETCH_ONCE")]).optional(),
"weatherSnapshots": z.array(ShelterWeatherSnapshotSchema).max(25).optional()}).strict();
export type SimulationBaselineInput = z.infer<typeof SimulationBaselineInputSchema>;

export const ScenarioTypeSchema = z.union([z.literal("TEMPERATURE_CHANGE"), z.literal("ADDITIONAL_DONATION"), z.literal("INVENTORY_REDUCTION"), z.literal("OCCUPANCY_CHANGE"), z.literal("REQUIREMENT_CHANGE"), z.literal("COLLECTION_CENTRE_UNAVAILABLE"), z.literal("DELIVERY_DELAY"), z.literal("COMBINED_SCENARIO")]);
export type ScenarioType = z.infer<typeof ScenarioTypeSchema>;

export const TemperatureChangeSchema = z.object({"type": z.literal("TEMPERATURE_CHANGE").optional(),
"temperatureDeltaCelsius": z.number().min(-30).max(30),
"shelterIds": z.union([z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))).min(1).max(25), z.null()]).optional()}).strict();
export type TemperatureChange = z.infer<typeof TemperatureChangeSchema>;

export const AdditionalDonationSchema = z.object({"type": z.literal("ADDITIONAL_DONATION").optional(),
"centreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991)}).strict();
export type AdditionalDonation = z.infer<typeof AdditionalDonationSchema>;

export const InventoryReductionSchema = z.object({"type": z.literal("INVENTORY_REDUCTION").optional(),
"centreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991)}).strict();
export type InventoryReduction = z.infer<typeof InventoryReductionSchema>;

export const OccupancyChangeSchema = z.object({"type": z.literal("OCCUPANCY_CHANGE").optional(),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"newOccupancy": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"occupancyDelta": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(-9007199254740991).max(9007199254740991), z.null()]).optional(),
"occupancyChangePercent": z.union([z.number().min(-100).max(500), z.null()]).optional(),
"newVulnerablePopulation": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional()}).strict();
export type OccupancyChange = z.infer<typeof OccupancyChangeSchema>;

export const RequirementChangeSchema = z.object({"type": z.literal("REQUIREMENT_CHANGE").optional(),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"newRequiredQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991)}).strict();
export type RequirementChange = z.infer<typeof RequirementChangeSchema>;

export const CentreUnavailableSchema = z.object({"type": z.literal("COLLECTION_CENTRE_UNAVAILABLE").optional(),
"centreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))}).strict();
export type CentreUnavailable = z.infer<typeof CentreUnavailableSchema>;

export const DeliveryDelaySchema = z.object({"type": z.literal("DELIVERY_DELAY").optional(),
"allocationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"newExpectedArrivalAt": z.iso.datetime({ offset: true })}).strict();
export type DeliveryDelay = z.infer<typeof DeliveryDelaySchema>;

export const ModificationSchema = z.union([TemperatureChangeSchema, AdditionalDonationSchema, InventoryReductionSchema, OccupancyChangeSchema, RequirementChangeSchema, CentreUnavailableSchema, DeliveryDelaySchema]);
export type Modification = z.infer<typeof ModificationSchema>;

export const ScenarioDefinitionSchema = z.object({"id": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"name": z.string().min(1).max(200),
"type": ScenarioTypeSchema,
"modifications": z.array(ModificationSchema).min(1).max(20)}).strict();
export type ScenarioDefinition = z.infer<typeof ScenarioDefinitionSchema>;

export const SimulationRunRequestSchema = z.object({"baseline": SimulationBaselineInputSchema,
"scenario": ScenarioDefinitionSchema}).strict();
export type SimulationRunRequest = z.infer<typeof SimulationRunRequestSchema>;

export const SimulationResourceMetricsSchema = z.object({"resourceType": ResourceTypeSchema,
"totalAvailableInventory": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"eligibleAvailableInventory": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"verifiedCurrentRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"totalRequiredResources": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"netUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"recommendedAllocation": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"unusedInventory": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"eligibleUnusedStock": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"resourceCoveragePercentage": z.union([z.number(), z.null()]),
"inventoryUtilizationPercentage": z.number(),
"criticalShelterCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"highRiskShelterCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"unscoredShelterCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"maximumShelterRiskScore": z.union([z.number(), z.null()]),
"sheltersWithUnmetDemand": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"sheltersRequiringManualReview": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"fairShareTargetQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"fairShareAllocated": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"fairShareTargetCoveragePercentage": z.number(),
"minimumShelterCoveragePercentage": z.union([z.number(), z.null()]),
"criticalShelterCoveragePercentage": z.union([z.number(), z.null()])}).strict();
export type SimulationResourceMetrics = z.infer<typeof SimulationResourceMetricsSchema>;

export const SimulationShelterMetricsSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"verifiedCurrentOccupancy": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"projectedOccupancy": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"projectedVulnerablePopulation": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"verifiedCurrentRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"projectedRequired": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"eligibleIncoming": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"netUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"recommendedAllocation": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"remainingNetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"coveragePercentage": z.union([z.number(), z.null()]),
"fairnessTarget": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"fairShareAllocated": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"minimumTargetAchieved": z.boolean(),
"riskScore": z.union([z.number(), z.null()]),
"riskClassification": z.union([z.string(), z.null()]),
"manualReviewRequired": z.boolean()}).strict();
export type SimulationShelterMetrics = z.infer<typeof SimulationShelterMetricsSchema>;

export const InventoryAdjustmentSchema = z.object({"inventoryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"initialAvailable": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"hypotheticalReceived": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"unavailableQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"simulatedAvailable": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"sourceReceived": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"simulatedAccountedReceived": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991)}).strict();
export type InventoryAdjustment = z.infer<typeof InventoryAdjustmentSchema>;

export const SimulationPointSchema = z.object({"scenarioId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"sourceSnapshot": BatchAllocationRequestSchema,
"planningShelters": z.array(ShelterSchema),
"weatherSnapshots": z.array(ShelterWeatherSnapshotSchema),
"currentStateRiskAssessments": z.array(RiskAssessmentSchema),
"allocation": AllocationResultSchema,
"resourceMetrics": z.array(SimulationResourceMetricsSchema),
"shelterMetrics": z.array(SimulationShelterMetricsSchema),
"inventoryAdjustments": z.array(InventoryAdjustmentSchema),
"recalculatedShelterIds": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"reusedShelterIds": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"warnings": z.array(z.string()),
"assumptions": z.array(z.string()),
"manualReviewRequired": z.boolean(),
"sourceSnapshotStaleAtExecution": z.boolean(),
"weatherStaleAtExecutionShelterIds": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"snapshotVersion": z.string(),
"weatherSnapshotVersion": z.string(),
"derivedSnapshotVersion": z.string(),
"riskBasis": z.literal("HYPOTHETICAL_BEFORE_ALLOCATION").optional(),
"simulationOnly": z.literal(true).optional(),
"planningOnly": z.literal(true).optional(),
"conservationVerified": z.literal(true).optional()}).strict();
export type SimulationPoint = z.infer<typeof SimulationPointSchema>;

export const MetricDeltaSchema = z.object({"metric": z.string(),
"before": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.number(), z.null()]),
"after": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.number(), z.null()]),
"delta": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.number(), z.null()]),
"unit": z.union([z.literal("UNITS"), z.literal("PEOPLE"), z.literal("SHELTERS"), z.literal("PERCENTAGE_POINTS"), z.literal("SCORE_POINTS")])}).strict();
export type MetricDelta = z.infer<typeof MetricDeltaSchema>;

export const ResourceDifferenceSchema = z.object({"resourceType": ResourceTypeSchema,
"metrics": z.array(MetricDeltaSchema),
"demandChanged": z.boolean(),
"explanations": z.array(z.string())}).strict();
export type ResourceDifference = z.infer<typeof ResourceDifferenceSchema>;

export const ShelterDifferenceSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"metrics": z.array(MetricDeltaSchema),
"changed": z.boolean(),
"beforeManualReviewRequired": z.boolean(),
"afterManualReviewRequired": z.boolean()}).strict();
export type ShelterDifference = z.infer<typeof ShelterDifferenceSchema>;

export const AllocationChangeSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"beforeQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"afterQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"deltaQuantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER)}).strict();
export type AllocationChange = z.infer<typeof AllocationChangeSchema>;

export const ScenarioComparisonSchema = z.object({"resourceMetrics": z.array(ResourceDifferenceSchema),
"shelterMetrics": z.array(ShelterDifferenceSchema),
"allocationChanges": z.array(AllocationChangeSchema),
"explanations": z.array(z.string()),
"tradeOffs": z.array(z.string()),
"assumptions": z.array(z.string()),
"manualReviewRequired": z.boolean()}).strict();
export type ScenarioComparison = z.infer<typeof ScenarioComparisonSchema>;

export const SimulationRunDataSchema = z.object({"simulationId": z.string(),
"baseline": SimulationPointSchema,
"warnings": z.array(z.string()),
"assumptions": z.array(z.string()),
"snapshotVersion": z.string(),
"weatherSnapshotVersion": z.string(),
"configurationVersion": z.string(),
"algorithmVersion": z.string(),
"generatedAt": z.iso.datetime({ offset: true }),
"simulationOnly": z.literal(true).optional(),
"planningOnly": z.literal(true).optional(),
"definition": ScenarioDefinitionSchema,
"scenario": SimulationPointSchema,
"comparison": ScenarioComparisonSchema}).strict();
export type SimulationRunData = z.infer<typeof SimulationRunDataSchema>;

export const Success_SimulationRunData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": SimulationRunDataSchema}).strict();
export type Success_SimulationRunData_ = z.infer<typeof Success_SimulationRunData_Schema>;

export const ComparisonObjectiveSchema = z.union([z.literal("MINIMIZE_UNMET_DEMAND"), z.literal("IMPROVE_CRITICAL_SHELTER_COVERAGE"), z.literal("IMPROVE_MINIMUM_SHELTER_COVERAGE")]);
export type ComparisonObjective = z.infer<typeof ComparisonObjectiveSchema>;

export const SimulationCompareRequestSchema = z.object({"baseline": SimulationBaselineInputSchema,
"scenarios": z.array(ScenarioDefinitionSchema).min(1).max(5),
"objective": z.union([ComparisonObjectiveSchema, z.null()]).optional(),
"objectiveResource": z.union([ResourceTypeSchema, z.null()]).optional()}).strict();
export type SimulationCompareRequest = z.infer<typeof SimulationCompareRequestSchema>;

export const ScenarioIssueSchema = z.object({"code": z.string(),
"message": z.string(),
"modificationIndex": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.null()]).optional()}).strict();
export type ScenarioIssue = z.infer<typeof ScenarioIssueSchema>;

export const ScenarioOutcomeSchema = z.object({"definition": ScenarioDefinitionSchema,
"status": z.union([z.literal("COMPLETED"), z.literal("PARTIAL"), z.literal("INVALID")]),
"result": z.union([SimulationPointSchema, z.null()]),
"comparison": z.union([ScenarioComparisonSchema, z.null()]),
"issues": z.array(ScenarioIssueSchema)}).strict();
export type ScenarioOutcome = z.infer<typeof ScenarioOutcomeSchema>;

export const ObjectivePreferenceSchema = z.object({"objective": ComparisonObjectiveSchema,
"resourceType": ResourceTypeSchema,
"preferredScenarioId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]),
"objectiveValue": z.union([z.number(), z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.null()]),
"baselineCriticalShelterIds": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"assumptions": z.array(z.string()),
"conditionalOnly": z.literal(true).optional(),
"tieBreaking": z.literal("SCENARIO_ID_ASCENDING").optional()}).strict();
export type ObjectivePreference = z.infer<typeof ObjectivePreferenceSchema>;

export const SimulationCompareDataSchema = z.object({"simulationId": z.string(),
"baseline": SimulationPointSchema,
"warnings": z.array(z.string()),
"assumptions": z.array(z.string()),
"snapshotVersion": z.string(),
"weatherSnapshotVersion": z.string(),
"configurationVersion": z.string(),
"algorithmVersion": z.string(),
"generatedAt": z.iso.datetime({ offset: true }),
"simulationOnly": z.literal(true).optional(),
"planningOnly": z.literal(true).optional(),
"scenarios": z.array(ScenarioOutcomeSchema),
"preference": z.union([ObjectivePreferenceSchema, z.null()]),
"partial": z.boolean()}).strict();
export type SimulationCompareData = z.infer<typeof SimulationCompareDataSchema>;

export const Success_SimulationCompareData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": SimulationCompareDataSchema}).strict();
export type Success_SimulationCompareData_ = z.infer<typeof Success_SimulationCompareData_Schema>;

export const DeliveryAllocationSchema = z.object({"id": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"collectionCentreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"inventoryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"status": z.union([z.literal("PROPOSED"), z.literal("APPROVED"), z.literal("REJECTED"), z.literal("RESERVED"), z.literal("IN_TRANSIT"), z.literal("DELIVERED"), z.literal("CANCELLED")]),
"version": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"requirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"inventoryVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"deliveryId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]).optional(),
"deletedAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional()}).strict();
export type DeliveryAllocation = z.infer<typeof DeliveryAllocationSchema>;

export const DeliveryStateSchema = z.union([z.literal("PENDING"), z.literal("CLAIMED"), z.literal("PICKED_UP"), z.literal("IN_TRANSIT"), z.literal("DELIVERED"), z.literal("CANCELLED"), z.literal("FAILED"), z.literal("RETURNED"), z.literal("Pending"), z.literal("In transit"), z.literal("Delivered")]);
export type DeliveryState = z.infer<typeof DeliveryStateSchema>;

export const DeliveryLocationSchema = z.object({"id": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]).optional(),
"name": z.union([z.string().min(1).max(200), z.null()]).optional(),
"lat": z.union([z.number().min(-90).max(90), z.null()]).optional(),
"lng": z.union([z.number().min(-180).max(180), z.null()]).optional()}).strict();
export type DeliveryLocation = z.infer<typeof DeliveryLocationSchema>;

export const DeliveryCoordinatesSchema = z.object({"lat": z.number().min(-90).max(90),
"lng": z.number().min(-180).max(180),
"observedAt": z.iso.datetime({ offset: true }),
"accuracyMeters": z.union([z.number().max(100000).gt(0), z.null()]).optional()}).strict();
export type DeliveryCoordinates = z.infer<typeof DeliveryCoordinatesSchema>;

export const ApproximateReferenceSchema = z.object({"lat": z.number().min(-90).max(90),
"lng": z.number().min(-180).max(180),
"label": z.string().min(1).max(200)}).strict();
export type ApproximateReference = z.infer<typeof ApproximateReferenceSchema>;

export const DeliverySnapshotSchema = z.object({"deliveryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"allocationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"centreId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"status": DeliveryStateSchema,
"version": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"allocationVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"destinationRevision": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"requirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"originalRequiredQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"pickupLocation": z.union([DeliveryLocationSchema, z.null()]).optional(),
"currentDestination": z.union([DeliveryLocationSchema, z.null()]).optional(),
"currentCoordinates": z.union([DeliveryCoordinatesSchema, z.null()]).optional(),
"approximateReferenceLocation": z.union([ApproximateReferenceSchema, z.null()]).optional(),
"hasAssignedVolunteer": z.union([z.boolean(), z.null()]).optional(),
"custodyStatus": z.union([z.union([z.literal("AT_CENTRE"), z.literal("WITH_VOLUNTEER"), z.literal("DELIVERED"), z.literal("RETURNED")]), z.null()]).optional(),
"deletedAt": z.union([z.iso.datetime({ offset: true }), z.null()]).optional(),
"isDemo": z.boolean().optional()}).strict();
export type DeliverySnapshot = z.infer<typeof DeliverySnapshotSchema>;

export const DeliveryVersionObservationSchema = z.object({"deliveryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"version": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"allocationVersion": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"destinationRevision": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"observedAt": z.iso.datetime({ offset: true })}).strict();
export type DeliveryVersionObservation = z.infer<typeof DeliveryVersionObservationSchema>;

export const ReallocationSnapshotSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"snapshotGeneratedAt": z.iso.datetime({ offset: true }),
"shelters": z.array(ShelterSchema).min(1).max(25),
"collectionCentres": z.array(CollectionCentreSchema).min(1).max(50),
"inventory": z.array(ResourceInventorySchema).max(300).optional(),
"allocations": z.array(DeliveryAllocationSchema).max(10000).optional(),
"deliveries": z.array(DeliverySnapshotSchema).min(1).max(10000),
"commitmentSnapshotComplete": z.boolean().optional(),
"candidateShelterIds": z.union([z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))).min(1).max(25), z.null()]).optional(),
"weatherSnapshots": z.array(ShelterWeatherSnapshotSchema).max(25).optional(),
"riskSnapshots": z.array(RiskAssessmentSchema).max(25).optional(),
"weatherMode": z.union([z.literal("SNAPSHOT_ONLY"), z.literal("FETCH_ONCE")]).optional(),
"forecastHours": z.union([z.literal(24), z.literal(48)]).optional(),
"demonstrationOnly": z.boolean().optional(),
"latestDeliveryVersions": z.array(DeliveryVersionObservationSchema).max(25).optional(),
"confirmedIncoming": z.union([z.array(DemandIncomingSchema).max(10000), z.null()]).optional()}).strict();
export type ReallocationSnapshot = z.infer<typeof ReallocationSnapshotSchema>;

export const ReallocationRequestSchema = z.object({"snapshot": ReallocationSnapshotSchema,
"deliveryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))}).strict();
export type ReallocationRequest = z.infer<typeof ReallocationRequestSchema>;

export const RecommendationStatusSchema = z.union([z.literal("KEEP_CURRENT_DESTINATION"), z.literal("RECONFIRM_CURRENT_DESTINATION"), z.literal("REASSIGNMENT_RECOMMENDED"), z.literal("MANUAL_REVIEW_REQUIRED"), z.literal("NO_ELIGIBLE_DESTINATION"), z.literal("INSUFFICIENT_DATA")]);
export type RecommendationStatus = z.infer<typeof RecommendationStatusSchema>;

export const OriginalRequirementReviewSchema = z.object({"originalRequiredQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"updatedRequiredQuantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"availableShelterResources": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"incomingIncludingReviewed": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"incomingExcludingReviewed": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"netDemandExcludingReviewed": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"neededPortionOfBundle": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"recordedRequirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"currentRequirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"requirementChanged": z.union([z.boolean(), z.null()])}).strict();
export type OriginalRequirementReview = z.infer<typeof OriginalRequirementReviewSchema>;

export const ReallocationCandidateSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"eligibility": z.union([z.literal("ELIGIBLE"), z.literal("INELIGIBLE"), z.literal("MANUAL_REVIEW")]),
"reasons": z.array(z.string()),
"verifiedRequirement": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"availableShelterResources": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"confirmedIncomingExcludingReviewed": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"netDemandExcludingReviewed": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"remainingDemandAfterBundle": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]).optional(),
"requirementVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]).optional(),
"riskScore": z.union([z.number(), z.null()]).optional(),
"riskClassification": z.union([z.string(), z.null()]).optional(),
"distanceKm": z.union([z.number(), z.null()]).optional(),
"distanceUncertain": z.boolean().optional(),
"priorityScore": z.union([z.number(), z.null()]).optional(),
"priorityBreakdown": z.union([PriorityBreakdownSchema, z.null()]).optional(),
"manualReviewRequired": z.boolean().optional(),
"canAcceptWholeBundle": z.boolean().optional()}).strict();
export type ReallocationCandidate = z.infer<typeof ReallocationCandidateSchema>;

export const DistanceOriginSchema = z.object({"kind": z.union([z.literal("FRESH_DELIVERY_COORDINATES"), z.literal("COLLECTION_CENTRE_BEFORE_PICKUP"), z.literal("APPROXIMATE_REFERENCE"), z.literal("UNAVAILABLE")]),
"lat": z.union([z.number().min(-90).max(90), z.null()]),
"lng": z.union([z.number().min(-180).max(180), z.null()]),
"label": z.string(),
"uncertain": z.boolean(),
"coordinateAgeSeconds": z.union([z.number(), z.null()]).optional(),
"warnings": z.array(z.string()),
"method": z.literal("HAVERSINE_GREAT_CIRCLE").optional()}).strict();
export type DistanceOrigin = z.infer<typeof DistanceOriginSchema>;

export const BackendReassignmentPayloadSchema = z.object({"version": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"destinationRevision": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"allocationVersion": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"requirementVersion": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"reason": z.string().min(1).max(1000)}).strict();
export type BackendReassignmentPayload = z.infer<typeof BackendReassignmentPayloadSchema>;

export const CommitmentShelterMetricsSchema = z.object({"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"physicalShortage": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"confirmedIncoming": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"netUnmetDemand": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"riskScore": z.union([z.number(), z.null()]),
"riskClassification": z.union([z.string(), z.null()])}).strict();
export type CommitmentShelterMetrics = z.infer<typeof CommitmentShelterMetricsSchema>;

export const ReassignmentSimulationSchema = z.object({"simulationOnly": z.literal(true).optional(),
"beforeShelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"afterShelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991),
"resourceType": ResourceTypeSchema,
"before": z.array(CommitmentShelterMetricsSchema),
"after": z.array(CommitmentShelterMetricsSchema),
"sourceCommitmentReleased": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"targetCommitmentAdded": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991),
"inventoryFingerprintBefore": z.string(),
"inventoryFingerprintAfter": z.string(),
"inventoryUnchanged": z.literal(true).optional(),
"pickupLocation": z.union([DeliveryLocationSchema, z.null()]),
"pickupUnchanged": z.literal(true).optional(),
"custodyStatus": z.union([z.string(), z.null()]),
"custodyUnchanged": z.literal(true).optional(),
"deliveryStatusBefore": z.string(),
"deliveryStatusAfter": z.string(),
"commitmentQuantityConserved": z.literal(true).optional(),
"riskBasis": z.literal("HYPOTHETICAL_COMMITMENT_ADJUSTED_NOT_PHYSICAL_RECEIPT").optional(),
"originalUnmetDemandIncrease": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"warnings": z.array(z.string())}).strict();
export type ReassignmentSimulation = z.infer<typeof ReassignmentSimulationSchema>;

export const ReallocationMetadataSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"snapshotGeneratedAt": z.iso.datetime({ offset: true }),
"snapshotAgeSeconds": z.number(),
"snapshotVersion": z.string(),
"weatherSnapshotVersion": z.string(),
"configurationVersion": z.string(),
"demonstrationOnly": z.boolean(),
"planningOnly": z.boolean(),
"commitmentSnapshotComplete": z.boolean()}).strict();
export type ReallocationMetadata = z.infer<typeof ReallocationMetadataSchema>;

export const ReallocationRecommendationSchema = z.object({"deliveryId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"allocationId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]),
"currentShelterId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]),
"recommendedShelterId": z.union([z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")), z.null()]),
"recommendationStatus": RecommendationStatusSchema,
"resourceType": z.union([ResourceTypeSchema, z.null()]),
"quantity": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0).max(9007199254740991), z.null()]),
"deliveryVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"allocationVersion": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"destinationRevision": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991), z.null()]),
"originalRequirement": z.union([OriginalRequirementReviewSchema, z.null()]),
"rankedAlternatives": z.array(ReallocationCandidateSchema),
"excludedCandidates": z.array(ReallocationCandidateSchema),
"manualReviewCandidates": z.array(ReallocationCandidateSchema),
"distanceOrigin": z.union([DistanceOriginSchema, z.null()]),
"priorityBreakdown": z.union([PriorityBreakdownSchema, z.null()]),
"proposedReassignment": z.union([BackendReassignmentPayloadSchema, z.null()]),
"simulation": z.union([ReassignmentSimulationSchema, z.null()]),
"explanation": z.string(),
"reasons": z.array(z.string()),
"warnings": z.array(z.string()),
"tradeOffs": z.array(z.string()),
"manualReviewRequired": z.literal(true).optional(),
"requiresAdminApproval": z.literal(true).optional(),
"recommendationOnly": z.literal(true).optional(),
"grantsExecutionPermission": z.literal(false).optional(),
"planningOnly": z.boolean(),
"algorithmVersion": z.string(),
"generatedAt": z.iso.datetime({ offset: true }),
"snapshotMetadata": ReallocationMetadataSchema}).strict();
export type ReallocationRecommendation = z.infer<typeof ReallocationRecommendationSchema>;

export const Success_ReallocationRecommendation_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": ReallocationRecommendationSchema}).strict();
export type Success_ReallocationRecommendation_ = z.infer<typeof Success_ReallocationRecommendation_Schema>;

export const ReallocationBatchRequestSchema = z.object({"snapshot": ReallocationSnapshotSchema,
"deliveryIds": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))).min(1).max(25)}).strict();
export type ReallocationBatchRequest = z.infer<typeof ReallocationBatchRequestSchema>;

export const CommitmentSchema = z.object({"allocationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"shelterId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"resourceType": ResourceTypeSchema,
"quantity": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(1).max(9007199254740991)}).strict();
export type Commitment = z.infer<typeof CommitmentSchema>;

export const ReallocationBatchDataSchema = z.object({"recommendations": z.array(ReallocationRecommendationSchema),
"processingOrder": z.array(z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$"))),
"simulatedCommitments": z.array(CommitmentSchema),
"commitmentConservationVerified": z.literal(true).optional(),
"inventoryUnchanged": z.literal(true).optional(),
"recommendationOnly": z.literal(true).optional(),
"requiresAdminApproval": z.literal(true).optional(),
"grantsExecutionPermission": z.literal(false).optional(),
"warnings": z.array(z.string()),
"snapshotMetadata": ReallocationMetadataSchema,
"algorithmVersion": z.string(),
"generatedAt": z.iso.datetime({ offset: true })}).strict();
export type ReallocationBatchData = z.infer<typeof ReallocationBatchDataSchema>;

export const Success_ReallocationBatchData_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": ReallocationBatchDataSchema}).strict();
export type Success_ReallocationBatchData_ = z.infer<typeof Success_ReallocationBatchData_Schema>;

export const ExplanationContextSchema = z.object({"organizationId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"synthetic": z.boolean().optional(),
"risks": z.array(RiskAssessmentSchema).max(25).optional(),
"demands": z.array(DemandEstimateSchema).max(25).optional(),
"allocation": z.union([AllocationResultSchema, z.null()]).optional(),
"simulation": z.union([SimulationRunDataSchema, SimulationCompareDataSchema, z.null()]).optional(),
"reallocation": z.union([ReallocationRecommendationSchema, ReallocationBatchDataSchema, z.null()]).optional(),
"weatherSnapshots": z.array(ShelterWeatherSnapshotSchema).max(25).optional()}).strict();
export type ExplanationContext = z.infer<typeof ExplanationContextSchema>;

export const ExplanationRequestSchema = z.object({"context": ExplanationContextSchema,
"language": z.union([z.union([z.literal("en"), z.literal("hi"), z.literal("hinglish")]), z.null()]).optional()}).strict();
export type ExplanationRequest = z.infer<typeof ExplanationRequestSchema>;

export const AdvisoryActionSchema = z.object({"priority": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"action": z.union([z.literal("REVIEW_PRIORITY"), z.literal("REVIEW_SHORTAGE"), z.literal("REVIEW_ALLOCATION"), z.literal("REVIEW_SCENARIO"), z.literal("REVIEW_REASSIGNMENT"), z.literal("VERIFY_DATA")]),
"text": z.string(),
"evidenceReferences": z.array(z.string().regex(new RegExp("^F[0-9]{4}$"))),
"requiresHumanApproval": z.literal(true).optional()}).strict();
export type AdvisoryAction = z.infer<typeof AdvisoryActionSchema>;

export const EvidenceFactSchema = z.object({"evidenceId": z.string().regex(new RegExp("^F[0-9]{4}$")),
"subjectId": z.string().regex(new RegExp("^[A-Za-z0-9_-]{1,128}$")),
"metric": z.string(),
"value": z.union([z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER), z.number(), z.string(), z.null()]),
"unit": z.string(),
"resourceType": z.union([ResourceTypeSchema, z.null()]).optional(),
"basis": z.union([z.literal("CURRENT"), z.literal("PROJECTED"), z.literal("RECOMMENDED"), z.literal("HYPOTHETICAL"), z.literal("METADATA")]),
"sourcePath": z.string(),
"asOf": z.iso.datetime({ offset: true })}).strict();
export type EvidenceFact = z.infer<typeof EvidenceFactSchema>;

export const TokenUsageSchema = z.object({"inputTokens": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0),
"outputTokens": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0),
"totalTokens": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER).min(0)}).strict();
export type TokenUsage = z.infer<typeof TokenUsageSchema>;

export const AIExplanationSchema = z.object({"summary": z.string(),
"keyFindings": z.array(z.string()),
"recommendations": z.array(AdvisoryActionSchema),
"warnings": z.array(z.string()),
"assumptions": z.array(z.string()),
"evidenceReferences": z.array(z.string().regex(new RegExp("^F[0-9]{4}$"))),
"facts": z.array(EvidenceFactSchema),
"requiresHumanApproval": z.literal(true).optional(),
"advisoryOnly": z.literal(true).optional(),
"grantsExecutionPermission": z.literal(false).optional(),
"language": z.union([z.literal("en"), z.literal("hi"), z.literal("hinglish")]),
"provider": z.union([z.literal("AMAZON_BEDROCK"), z.literal("DETERMINISTIC")]),
"generationMode": z.union([z.literal("BEDROCK"), z.literal("DETERMINISTIC_FALLBACK")]),
"providerExecution": z.union([z.literal("NOT_CALLED"), z.literal("MOCKED"), z.literal("UNVERIFIED_LIVE")]),
"fallbackReason": z.union([z.string(), z.null()]),
"tokenUsage": z.union([TokenUsageSchema, z.null()]),
"contextFingerprint": z.string(),
"omittedFactCount": z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
"requiresStructuredInputs": z.boolean(),
"suggestedCalculationEndpoint": z.union([z.string(), z.null()]),
"synthetic": z.boolean(),
"generatedAt": z.iso.datetime({ offset: true })}).strict();
export type AIExplanation = z.infer<typeof AIExplanationSchema>;

export const Success_AIExplanation_Schema = z.object({"success": z.literal(true).optional(),
"message": z.string(),
"data": AIExplanationSchema}).strict();
export type Success_AIExplanation_ = z.infer<typeof Success_AIExplanation_Schema>;

export const HistoryMessageSchema = z.object({"role": z.union([z.literal("user"), z.literal("assistant")]),
"content": z.string().min(1).max(2000)}).strict();
export type HistoryMessage = z.infer<typeof HistoryMessageSchema>;

export const AssistantRequestSchema = z.object({"context": ExplanationContextSchema,
"language": z.union([z.union([z.literal("en"), z.literal("hi"), z.literal("hinglish")]), z.null()]).optional(),
"question": z.string().min(1).max(2000),
"history": z.array(HistoryMessageSchema).max(6).optional()}).strict();
export type AssistantRequest = z.infer<typeof AssistantRequestSchema>;

export const aiContracts = {
health: { method: 'GET', path: '/api/v1/health', request: z.object({}).strict(), response: Success_HealthData_Schema },
capabilities: { method: 'GET', path: '/api/v1/ai/capabilities', request: z.object({}).strict(), response: Success_AICapabilities_Schema },
weatherCurrent: { method: 'GET', path: '/api/v1/weather/current', request: z.object({"latitude": z.number().min(-90).max(90),
"longitude": z.number().min(-180).max(180)}).strict(), response: Success_WeatherData_Schema },
weatherForecast: { method: 'GET', path: '/api/v1/weather/forecast', request: z.object({"latitude": z.number().min(-90).max(90),
"longitude": z.number().min(-180).max(180),
"hours": ForecastHoursSchema.optional()}).strict(), response: Success_WeatherData_Schema },
weatherBatch: { method: 'POST', path: '/api/v1/weather/batch', request: WeatherBatchInputSchema, response: Success_WeatherBatchData_Schema },
risk: { method: 'POST', path: '/api/v1/risk/assess', request: SingleRiskRequestSchema, response: Success_RiskAssessment_Schema },
riskBatch: { method: 'POST', path: '/api/v1/risk/batch', request: BatchRiskRequestSchema, response: Success_RiskBatchData_Schema },
riskRanking: { method: 'POST', path: '/api/v1/risk/rank', request: BatchRiskRequestSchema, response: Success_RiskRankingData_Schema },
demand: { method: 'POST', path: '/api/v1/demand/estimate', request: SingleDemandRequestSchema, response: Success_DemandEstimate_Schema },
demandBatch: { method: 'POST', path: '/api/v1/demand/batch', request: BatchDemandRequestSchema, response: Success_DemandBatchData_Schema },
demandSummary: { method: 'POST', path: '/api/v1/demand/summary', request: BatchDemandRequestSchema, response: Success_DemandSummaryData_Schema },
allocation: { method: 'POST', path: '/api/v1/allocation/batch', request: BatchAllocationRequestSchema, response: Success_AllocationResult_Schema },
simulation: { method: 'POST', path: '/api/v1/simulation/run', request: SimulationRunRequestSchema, response: Success_SimulationRunData_Schema },
simulationCompare: { method: 'POST', path: '/api/v1/simulation/compare', request: SimulationCompareRequestSchema, response: Success_SimulationCompareData_Schema },
reallocation: { method: 'POST', path: '/api/v1/reallocation/recommend', request: ReallocationRequestSchema, response: Success_ReallocationRecommendation_Schema },
reallocationBatch: { method: 'POST', path: '/api/v1/reallocation/batch', request: ReallocationBatchRequestSchema, response: Success_ReallocationBatchData_Schema },
explainRisk: { method: 'POST', path: '/api/v1/ai/explain/risk', request: ExplanationRequestSchema, response: Success_AIExplanation_Schema },
explainDemand: { method: 'POST', path: '/api/v1/ai/explain/demand', request: ExplanationRequestSchema, response: Success_AIExplanation_Schema },
explainAllocation: { method: 'POST', path: '/api/v1/ai/explain/allocation', request: ExplanationRequestSchema, response: Success_AIExplanation_Schema },
explainReallocation: { method: 'POST', path: '/api/v1/ai/explain/reallocation', request: ExplanationRequestSchema, response: Success_AIExplanation_Schema },
assistant: { method: 'POST', path: '/api/v1/ai/assistant', request: AssistantRequestSchema, response: Success_AIExplanation_Schema }
} as const;
export type AIOperation = keyof typeof aiContracts;
export type AIInput<K extends AIOperation> = z.infer<(typeof aiContracts)[K]['request']>;
export type AIOutput<K extends AIOperation> = z.infer<(typeof aiContracts)[K]['response']>['data'];
