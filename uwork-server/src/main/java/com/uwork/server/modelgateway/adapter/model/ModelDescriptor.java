package com.uwork.server.modelgateway.adapter.model;

import com.uwork.server.common.BillingProfile;
import com.uwork.server.common.ModelPurpose;
import java.util.List;
import java.util.Map;

/** 规范化模型描述：解析优先级固定为运营覆盖 > 供应商模型元数据登记 > unknown。 */
public record ModelDescriptor(
        String modelId,
        String upstreamModelId,
        ModelPurpose purpose,
        BillingProfile billingProfile,
        List<String> capabilities,
        List<Integer> dimensionOptions,
        Integer dimensionDefault,
        Integer effectiveDimension,
        Map<String, PriceTypeBinding> priceTypeBindings,
        DescriptorSource source) {

    public ModelDescriptor {
        purpose = purpose == null ? ModelPurpose.UNKNOWN : purpose;
        billingProfile = billingProfile == null ? BillingProfile.UNKNOWN : billingProfile;
        capabilities = capabilities == null ? List.of() : List.copyOf(capabilities);
        dimensionOptions = dimensionOptions == null ? List.of() : List.copyOf(dimensionOptions);
        priceTypeBindings = priceTypeBindings == null ? Map.of() : Map.copyOf(priceTypeBindings);
        source = source == null ? DescriptorSource.UNKNOWN : source;
    }

    public boolean isKnown() {
        return purpose != ModelPurpose.UNKNOWN && billingProfile != BillingProfile.UNKNOWN;
    }
}
