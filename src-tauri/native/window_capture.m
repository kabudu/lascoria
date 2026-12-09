#import <AppKit/AppKit.h>
#import <ScreenCaptureKit/ScreenCaptureKit.h>
#import "window_accessibility.h"

// Every grant, callback and invalidation is serialized on the main queue.
typedef void (*WindowReply)(uint64_t request, const char *result);
static void reply(WindowReply callback, uint64_t request, NSString *result) {
    callback(request, result.UTF8String);
}

API_AVAILABLE(macos(15.2))
@interface LascoriaWindowCapture : NSObject <SCContentSharingPickerObserver>
@property(nonatomic, strong) SCContentFilter *filter;
@property(nonatomic, copy) NSString *lease;
@property(nonatomic) uint64_t selection;
@property(nonatomic) WindowReply completion;
@property(nonatomic) BOOL capturing;
@property(nonatomic) BOOL interacts;
@property(nonatomic) CGWindowID windowID;
@property(nonatomic) pid_t owner;
@property(nonatomic, strong) id accessibilityWindow;
- (void)clear;
@end

@implementation LascoriaWindowCapture
- (instancetype)init {
    self = [super init];
    if (self) {
        [[[NSWorkspace sharedWorkspace] notificationCenter]
            addObserver:self selector:@selector(interactiveSessionEnded:)
            name:NSWorkspaceSessionDidResignActiveNotification object:nil];
        [[NSDistributedNotificationCenter defaultCenter]
            addObserver:self selector:@selector(interactiveSessionEnded:)
            name:@"com.apple.screenIsLocked" object:nil];
    }
    return self;
}
- (void)interactiveSessionEnded:(NSNotification *)notification {
    (void)notification;
    dispatch_async(dispatch_get_main_queue(), ^{ [self clear]; });
}
- (void)finish:(NSString *)name {
    if (!self.completion) return;
    WindowReply completion = self.completion;
    self.completion = NULL;
    SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
    [picker removeObserver:self];
    picker.active = NO;
    reply(completion, self.selection, name);
}
- (void)clear {
    self.filter = nil;
    self.accessibilityWindow = nil;
    self.interacts = NO;
    self.lease = nil;
    [self finish:nil];
}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker didCancelForStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{ [self clear]; });
}
- (void)contentSharingPickerStartDidFailWithError:(NSError *)error {
    dispatch_async(dispatch_get_main_queue(), ^{ [self clear]; });
}
- (void)contentSharingPicker:(SCContentSharingPicker *)picker
         didUpdateWithFilter:(SCContentFilter *)filter forStream:(SCStream *)stream {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.completion) return;
        SCWindow *window = filter.includedWindows.firstObject;
        if (filter.style != SCShareableContentStyleWindow || filter.includedWindows.count != 1 || filter.includedDisplays.count ||
            filter.includedApplications.count || !window.owningApplication ||
            window.owningApplication.processID == NSProcessInfo.processInfo.processIdentifier) {
            [self clear];
            return;
        }
        self.windowID = window.windowID;
        self.owner = window.owningApplication.processID;
        if (self.interacts) {
            self.accessibilityWindow = CFBridgingRelease(retainExactWindow(self.windowID, self.owner));
        }
        self.filter = filter;
        NSString *name = window.owningApplication.applicationName;
        [self finish:name.length ? name : @"Shared window"];
    });
}
@end

API_AVAILABLE(macos(15.2))
static LascoriaWindowCapture *capture(void) {
    static LascoriaWindowCapture *state;
    if (!state) state = [LascoriaWindowCapture new];
    return state;
}

bool lascoria_window_supported(void) {
    if (@available(macOS 15.2, *)) return true;
    return false;
}

void lascoria_window_pick(uint64_t request, const char *leaseValue, bool interacts, WindowReply completion) {
    NSString *lease = [NSString stringWithUTF8String:leaseValue];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 15.2, *)) {
            LascoriaWindowCapture *state = capture();
            if (state.lease || state.completion) {
                reply(completion, request, nil);
                return;
            }
            state.lease = lease;
            state.interacts = interacts;
            state.selection = request;
            state.completion = completion;
            SCContentSharingPicker *picker = SCContentSharingPicker.sharedPicker;
            SCContentSharingPickerConfiguration *configuration = [SCContentSharingPickerConfiguration new];
            configuration.allowedPickerModes = SCContentSharingPickerModeSingleWindow;
            configuration.allowsChangingSelectedContent = NO;
            if (NSBundle.mainBundle.bundleIdentifier) {
                configuration.excludedBundleIDs = @[NSBundle.mainBundle.bundleIdentifier];
            }
            picker.defaultConfiguration = configuration;
            [picker addObserver:state];
            picker.active = YES;
            [picker presentPickerUsingContentStyle:SCShareableContentStyleWindow];
        } else {
            reply(completion, request, nil);
        }
    });
}

void lascoria_window_stop(const char *leaseValue) {
    NSString *lease = [NSString stringWithUTF8String:leaseValue];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 15.2, *)) {
            LascoriaWindowCapture *state = capture();
            if ([state.lease isEqualToString:lease]) [state clear];
        }
    });
}

void lascoria_window_frame(uint64_t request, const char *leaseValue, WindowReply completion) {
    NSString *lease = [NSString stringWithUTF8String:leaseValue];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 15.2, *)) {
            LascoriaWindowCapture *state = capture();
            SCContentFilter *filter = state.filter;
            if (![state.lease isEqualToString:lease] || !filter || state.capturing) {
                reply(completion, request, nil);
                return;
            }
            CGSize size = filter.contentRect.size;
            if (size.width < 1 || size.height < 1) {
                [state clear];
                reply(completion, request, nil);
                return;
            }
            CGFloat scale = MIN(1, 1024 / MAX(size.width, size.height));
            SCStreamConfiguration *configuration = [SCStreamConfiguration new];
            configuration.width = MAX(2, floor(size.width * scale));
            configuration.height = MAX(2, floor(size.height * scale));
            configuration.showsCursor = NO;
            state.capturing = YES;
            [SCScreenshotManager captureImageWithFilter:filter configuration:configuration
                completionHandler:^(CGImageRef image, NSError *error) {
                    NSData *data = nil;
                    BOOL captured = image != NULL && !error;
                    if (captured) {
                        NSBitmapImageRep *bitmap = [[NSBitmapImageRep alloc] initWithCGImage:image];
                        for (NSNumber *quality in @[@0.65, @0.4, @0.2]) {
                            data = [bitmap representationUsingType:NSBitmapImageFileTypeJPEG
                                properties:@{NSImageCompressionFactor: quality}];
                            if (data.length && data.length <= 45000) break;
                        }
                    }
                    dispatch_async(dispatch_get_main_queue(), ^{
                        state.capturing = NO;
                        NSString *encoded = nil;
                        if ([state.lease isEqualToString:lease]) {
                            if (!captured) [state clear];
                            if (data.length && data.length <= 45000) {
                                encoded = [data base64EncodedStringWithOptions:0];
                            }
                        }
                        reply(completion, request, encoded);
                    });
                }];
        } else {
            reply(completion, request, nil);
        }
    });
}

void lascoria_window_active(uint64_t request, const char *leaseValue, WindowReply completion) {
    NSString *lease = [NSString stringWithUTF8String:leaseValue];
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 15.2, *)) {
            LascoriaWindowCapture *state = capture();
            if (state.filter && [state.lease isEqualToString:lease]) {
                reply(completion, request, state.accessibilityWindow ? @"interact" : @"observe");
                return;
            }
        }
        reply(completion, request, nil);
    });
}

bool lascoria_window_accessibility_allowed(void) {
    return AXIsProcessTrusted();
}

void lascoria_window_request_accessibility(void) {
    NSDictionary *options = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt: @YES};
    (void)AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)options);
}

void lascoria_window_control(uint64_t request, const char *leaseValue,
                             const char *labelValue, WindowReply completion) {
    NSString *lease = [NSString stringWithUTF8String:leaseValue];
    NSString *label = labelValue ? [NSString stringWithUTF8String:labelValue] : nil;
    dispatch_async(dispatch_get_main_queue(), ^{
        if (@available(macOS 15.2, *)) {
            LascoriaWindowCapture *state = capture();
            if (state.filter && state.interacts && state.accessibilityWindow &&
                [state.lease isEqualToString:lease]) {
                AXUIElementRef window = retainExactWindow(state.windowID, state.owner);
                if (window) {
                    BOOL same = CFEqual(window, (__bridge CFTypeRef)state.accessibilityWindow);
                    BOOL success = NO;
                    if (same && label) {
                        success = label.length && pressWindowButton(window, label);
                    } else if (same) {
                        NSRunningApplication *app = [NSRunningApplication
                            runningApplicationWithProcessIdentifier:state.owner];
                        success = [app activateWithOptions:0] &&
                            AXUIElementPerformAction(window, kAXRaiseAction) == kAXErrorSuccess;
                    }
                    CFRelease(window);
                    if (success) {
                        reply(completion, request, @"ok");
                        return;
                    }
                }
            }
        }
        reply(completion, request, nil);
    });
}
