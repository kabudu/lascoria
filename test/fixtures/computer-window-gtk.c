// Disposable X11 acceptance fixture. Run only in the isolated QA display.
#include <gtk/gtk.h>

static void run_check(GtkButton *button, gpointer result) {
    (void)button;
    gtk_label_set_text(GTK_LABEL(result), "Check passed");
    const char *file = g_getenv("LASCORIA_WINDOW_FIXTURE_RESULT");
    if (file != NULL) {
        g_file_set_contents(file, "pressed\n", -1, NULL);
    }
}

int main(int argc, char **argv) {
    gtk_init(&argc, &argv);
    GtkWidget *window = gtk_window_new(GTK_WINDOW_TOPLEVEL);
    gtk_window_set_title(GTK_WINDOW(window), "Lascoria Computer Use Fixture");
    gtk_window_set_default_size(GTK_WINDOW(window), 420, 260);

    GtkWidget *content = gtk_box_new(GTK_ORIENTATION_VERTICAL, 12);
    gtk_container_set_border_width(GTK_CONTAINER(content), 24);
    GtkWidget *result = gtk_label_new("Waiting for the check");
    GtkWidget *button = gtk_button_new_with_label("Run check");
    gtk_box_pack_start(GTK_BOX(content), result, FALSE, FALSE, 0);
    gtk_box_pack_start(GTK_BOX(content), button, FALSE, FALSE, 0);
    gtk_container_add(GTK_CONTAINER(window), content);
    g_signal_connect(button, "clicked", G_CALLBACK(run_check), result);
    g_signal_connect(window, "destroy", G_CALLBACK(gtk_main_quit), NULL);
    gtk_widget_show_all(window);
    gtk_main();
    return 0;
}
