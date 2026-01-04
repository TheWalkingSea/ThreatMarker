var result = 0;
var finally_ran = 0;
var catch_ran = 0;

while (true) {
    try {
        throw new Error("test");
    } catch (e) {
        catch_ran = 1;
        result = 1;
        break;
    } finally {
        finally_ran = 1;
    }
    result = 99;
}

result;
finally_ran;
catch_ran;