#import <ApplicationServices/ApplicationServices.h>
#import <Foundation/Foundation.h>

// The returned ref is owned by the caller. Public macOS APIs do not attach a
// Quartz window ID to an AX element. Only bind when both independently identify
// the same standard window for a process and its bounds match uniquely.
static AXUIElementRef retainExactWindow(CGWindowID identifier, pid_t owner);
static BOOL pressWindowButton(AXUIElementRef window, NSString *label);

static id axAttribute(AXUIElementRef element, CFStringRef name) {
    CFTypeRef value = NULL;
    if (AXUIElementCopyAttributeValue(element, name, &value) != kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}

static CGRect windowBounds(AXUIElementRef element) {
    id position = axAttribute(element, kAXPositionAttribute);
    id size = axAttribute(element, kAXSizeAttribute);
    CGPoint origin;
    CGSize dimensions;
    if (!position || !size || CFGetTypeID((__bridge CFTypeRef)position) != AXValueGetTypeID() ||
        CFGetTypeID((__bridge CFTypeRef)size) != AXValueGetTypeID() ||
        !AXValueGetValue((__bridge AXValueRef)position, kAXValueCGPointType, &origin) ||
        !AXValueGetValue((__bridge AXValueRef)size, kAXValueCGSizeType, &dimensions)) return CGRectNull;
    return (CGRect){origin, dimensions};
}

static AXUIElementRef retainExactWindow(CGWindowID identifier, pid_t owner) {
    if (!AXIsProcessTrusted() || owner <= 1) return NULL;
    NSArray *quartz = CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionAll | kCGWindowListExcludeDesktopElements, kCGNullWindowID));
    NSMutableArray<NSValue *> *candidates = [NSMutableArray new];
    CGRect target = CGRectNull;
    for (NSDictionary *window in quartz) {
        if ([window[(__bridge NSString *)kCGWindowOwnerPID] intValue] != owner ||
            [window[(__bridge NSString *)kCGWindowLayer] intValue] != 0) continue;
        NSDictionary *bounds = window[(__bridge NSString *)kCGWindowBounds];
        CGRect rect;
        if (!bounds || !CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds, &rect))
            return NULL;
        [candidates addObject:[NSValue valueWithRect:NSRectFromCGRect(rect)]];
        if ([window[(__bridge NSString *)kCGWindowNumber] unsignedIntValue] == identifier) target = rect;
    }
    if (CGRectIsNull(target) || CGRectIsEmpty(target)) return NULL;
    // The window server also lists app-owned auxiliary surfaces, including menus.
    // Reject only when another Quartz surface could be the same AX window.
    NSUInteger matches = 0;
    for (NSValue *candidate in candidates) {
        if (CGRectEqualToRect(target, NSRectToCGRect(candidate.rectValue)) && ++matches > 1) return NULL;
    }

    AXUIElementRef app = AXUIElementCreateApplication(owner);
    if (!app) return NULL;
    AXUIElementSetMessagingTimeout(app, 0.12f);
    CFIndex count = 0;
    CFArrayRef values = NULL;
    AXError status = AXUIElementGetAttributeValueCount(app, kAXWindowsAttribute, &count);
    if (status == kAXErrorSuccess && count > 0 && count <= 64) {
        status = AXUIElementCopyAttributeValues(app, kAXWindowsAttribute, 0, count, &values);
    }
    CFRelease(app);
    NSArray *windows = CFBridgingRelease(values);
    if (status != kAXErrorSuccess || count <= 0 || windows.count != (NSUInteger)count) return NULL;
    AXUIElementRef match = NULL;
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 0.45;
    for (id candidate in windows) {
        if (NSProcessInfo.processInfo.systemUptime >= deadline) return NULL;
        AXUIElementRef element = (__bridge AXUIElementRef)candidate;
        if (CFGetTypeID(element) != AXUIElementGetTypeID()) return NULL;
        AXUIElementSetMessagingTimeout(element, 0.12f);
        id subrole = axAttribute(element, kAXSubroleAttribute);
        if (subrole && ![subrole isEqual:(__bridge NSString *)kAXStandardWindowSubrole]) continue;
        CGRect bounds = windowBounds(element);
        if (CGRectIsNull(bounds)) return NULL;
        if (CGRectEqualToRect(target, bounds)) {
            if (match || !subrole) return NULL;
            match = element;
        }
    }
    if (match && NSProcessInfo.processInfo.systemUptime < deadline) return CFRetain(match);
    return NULL;
}

static BOOL pressWindowButton(AXUIElementRef window, NSString *label) {
    // No pointer events, global keys, shortcuts, menu bars, or windows reached
    // through relationships. Walk only this window's bounded child hierarchy.
    NSMutableArray *pending = [NSMutableArray arrayWithObject:(__bridge id)window];
    NSMutableSet *visited = [NSMutableSet new];
    AXUIElementRef button = NULL;
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 0.45;
    while (pending.count) {
        if (visited.count >= 100 || NSProcessInfo.processInfo.systemUptime >= deadline) return NO;
        id entry = pending.lastObject;
        [pending removeLastObject];
        if (CFGetTypeID((__bridge CFTypeRef)entry) != AXUIElementGetTypeID() ||
            [visited containsObject:entry]) continue;
        [visited addObject:entry];
        AXUIElementRef element = (__bridge AXUIElementRef)entry;
        AXUIElementSetMessagingTimeout(element, 0.12f);
        id role = axAttribute(element, kAXRoleAttribute);
        if (element != window &&
            [role isEqual:(__bridge NSString *)kAXWindowRole]) continue;
        if ([role isEqual:(__bridge NSString *)kAXButtonRole] &&
            ([axAttribute(element, kAXTitleAttribute) isEqual:label] ||
             [axAttribute(element, kAXDescriptionAttribute) isEqual:label])) {
            if (button) return NO;
            button = element;
        }
        CFIndex count = 0;
        AXError status = AXUIElementGetAttributeValueCount(element, kAXChildrenAttribute, &count);
        if (status == kAXErrorAttributeUnsupported || status == kAXErrorNoValue) continue;
        if (status != kAXErrorSuccess || count < 0 || count > 100 - (CFIndex)pending.count)
            return NO;
        if (count == 0) continue;
        CFArrayRef children = NULL;
        if (AXUIElementCopyAttributeValues(element, kAXChildrenAttribute, 0, count, &children) !=
            kAXErrorSuccess || !children) return NO;
        [pending addObjectsFromArray:CFBridgingRelease(children)];
    }
    if (!button || NSProcessInfo.processInfo.systemUptime >= deadline ||
        ![axAttribute(button, kAXEnabledAttribute) isEqual:@YES]) return NO;
    id owningWindow = axAttribute(button, kAXWindowAttribute);
    if (!owningWindow || !CFEqual((__bridge CFTypeRef)owningWindow, window)) return NO;
    return AXUIElementPerformAction(button, kAXPressAction) == kAXErrorSuccess;
}
