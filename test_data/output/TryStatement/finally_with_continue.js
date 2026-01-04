var result = 0;
var finally_ran = 0;
var iterations = 0;

{
    var i = 0;
    {
        iterations++;
        try {
            result = 0;
        } finally {
            finally_ran++;
        }

        i++;
    }
    {
        iterations++;
        try {
            result = 1;
        } finally {
            finally_ran++;
        }

        i++;
    }
    {
        iterations++;
        try {
            result = 2;
        } finally {
            finally_ran++;
        }
        result = 99;

        i++;
    }
}

99;
3;
3;